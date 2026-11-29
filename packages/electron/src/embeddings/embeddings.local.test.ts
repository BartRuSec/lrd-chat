import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

let tmpDir: string;

/**
 * One fake worker per `utilityProcess.fork()` call, tracked in order so a
 * test can reach "the worker the bridge just forked" (`fakeWorkers[0]`) and
 * drive its `message`/`exit` events manually — there's no real utility
 * process under Vitest. Shaped like the subset of `UtilityProcess` the
 * bridge actually uses (`postMessage`, `on('message'|'exit', ...)`).
 */
interface FakeWorker {
  postMessage: ReturnType<typeof vi.fn>;
  kill: ReturnType<typeof vi.fn>;
  on: (event: string, cb: (...args: unknown[]) => void) => void;
  emit: (event: string, ...args: unknown[]) => void;
}
let fakeWorkers: FakeWorker[] = [];
const createFakeWorker = (): FakeWorker => {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    postMessage: vi.fn(),
    kill: vi.fn(),
    on(event, cb) {
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
    },
    emit(event, ...args) {
      for (const cb of listeners.get(event) ?? []) cb(...args);
    },
  };
};
const mockFork = vi.fn((_modulePath: string) => {
  const w = createFakeWorker();
  fakeWorkers.push(w);
  return w;
});

vi.mock('electron', () => ({
  // `getModelsCacheDir()` joins this with 'models' — tests seed/inspect
  // files under `<tmpDir>/models/...` accordingly.
  app: { getPath: vi.fn(() => tmpDir) },
  utilityProcess: { fork: mockFork },
}));

vi.mock('../logging/logging.js', () => ({
  createLogger: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })),
}));

const { isModelDownloaded, deleteModel } = await import('./embeddings.local.js');

const MODEL_ID = 'Xenova/multilingual-e5-small';

function seedDownloaded(modelId: string): void {
  const onnxDir = path.join(tmpDir, 'models', modelId, 'onnx');
  fs.mkdirSync(onnxDir, { recursive: true });
  fs.writeFileSync(path.join(onnxDir, 'model_quantized.onnx'), 'fake-onnx-bytes');
}

/** The full-precision file alone, as a pre-`dtype`-fix install would have it cached. */
function seedStaleFullPrecisionOnly(modelId: string): void {
  const onnxDir = path.join(tmpDir, 'models', modelId, 'onnx');
  fs.mkdirSync(onnxDir, { recursive: true });
  fs.writeFileSync(path.join(onnxDir, 'model.onnx'), 'fake-fp32-onnx-bytes');
}

beforeEach(() => {
  vi.clearAllMocks();
  fakeWorkers = [];
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-local-embeddings-test-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('isModelDownloaded', () => {
  it('false when nothing has been downloaded', () => {
    expect(isModelDownloaded(MODEL_ID)).toBe(false);
  });

  it('true once the quantized .onnx file exists under <cacheDir>/<modelId>/onnx', () => {
    seedDownloaded(MODEL_ID);
    expect(isModelDownloaded(MODEL_ID)).toBe(true);
  });

  it('false when the onnx dir exists but has no .onnx file in it (e.g. an interrupted download)', () => {
    const onnxDir = path.join(tmpDir, 'models', MODEL_ID, 'onnx');
    fs.mkdirSync(onnxDir, { recursive: true });
    fs.writeFileSync(path.join(onnxDir, 'config.json'), '{}');
    expect(isModelDownloaded(MODEL_ID)).toBe(false);
  });

  it('false when only the full-precision model.onnx is cached, not the quantized variant getPipeline actually requests', () => {
    seedStaleFullPrecisionOnly(MODEL_ID);
    expect(isModelDownloaded(MODEL_ID)).toBe(false);
  });
});

describe('deleteModel', () => {
  it('removes a downloaded model entirely', () => {
    seedDownloaded(MODEL_ID);
    expect(isModelDownloaded(MODEL_ID)).toBe(true);

    deleteModel(MODEL_ID);

    expect(isModelDownloaded(MODEL_ID)).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'models', MODEL_ID))).toBe(false);
  });

  it('is a no-op on a model that was never downloaded', () => {
    expect(() => deleteModel('never-downloaded/model')).not.toThrow();
  });
});

/**
 * `embedTextsLocal`/`deleteModel` forward to a `utilityProcess` worker —
 * see `getWorker` in `embeddings.local.ts`. Each test here re-imports the
 * module fresh (`vi.resetModules()`) so the module-level `worker`/`pending`
 * singleton never leaks between tests; `isModelDownloaded`/`deleteModel`'s
 * own filesystem behavior is already covered above, so this block only
 * exercises the worker protocol (fork, init ordering, id correlation,
 * progress forwarding, crash → reject → respawn). The IPC-handler wiring
 * itself (`embed:downloadModel` etc.) is tested in `ipc/ipc.registry.test.ts`.
 */
describe('embeddings worker bridge', () => {
  let bridge: typeof import('./embeddings.local.js');

  beforeEach(async () => {
    vi.resetModules();
    bridge = await import('./embeddings.local.js');
  });

  it('forks the worker lazily, sending init with the cache dir before the first request', async () => {
    const resultPromise = bridge.embedTextsLocal(['hello'], MODEL_ID);

    expect(mockFork).toHaveBeenCalledTimes(1);
    expect(mockFork.mock.calls[0]?.[0]).toMatch(/embeddingsWorker\.js$/);

    const w = fakeWorkers[0];
    expect(w.postMessage).toHaveBeenNthCalledWith(1, { type: 'init', cacheDir: path.join(tmpDir, 'models') });
    expect(w.postMessage).toHaveBeenNthCalledWith(2, { id: 1, type: 'embed', texts: ['hello'], modelId: MODEL_ID });

    w.emit('message', { id: 1, type: 'result', vectors: [new Float32Array([1, 2, 3])] });
    await expect(resultPromise).resolves.toEqual([new Float32Array([1, 2, 3])]);
  });

  it('serializes concurrent requests — one in flight at a time, FIFO, the next sent only after the previous settles', async () => {
    const p1 = bridge.embedTextsLocal(['a'], MODEL_ID);
    const p2 = bridge.embedTextsLocal(['b'], MODEL_ID);
    const p3 = bridge.embedTextsLocal(['c'], MODEL_ID);
    expect(mockFork).toHaveBeenCalledTimes(1);

    const w = fakeWorkers[0];
    const embedIds = (): unknown[] =>
      w.postMessage.mock.calls.map((c) => c[0] as { id?: number; type: string }).filter((m) => m.type === 'embed').map((m) => m.id);
    expect(embedIds()).toEqual([1]);

    w.emit('message', { id: 1, type: 'result', vectors: [new Float32Array([8])] });
    await expect(p1).resolves.toEqual([new Float32Array([8])]);
    expect(embedIds()).toEqual([1, 2]);

    w.emit('message', { id: 2, type: 'result', vectors: [new Float32Array([9])] });
    await expect(p2).resolves.toEqual([new Float32Array([9])]);
    expect(embedIds()).toEqual([1, 2, 3]);

    w.emit('message', { id: 3, type: 'result', vectors: [new Float32Array([7])] });
    await expect(p3).resolves.toEqual([new Float32Array([7])]);
  });

  it('a crash rejects only the in-flight request; queued ones run on a freshly forked worker', async () => {
    const p1 = bridge.embedTextsLocal(['a'], MODEL_ID);
    const p2 = bridge.embedTextsLocal(['b'], MODEL_ID);
    expect(mockFork).toHaveBeenCalledTimes(1);

    fakeWorkers[0].emit('exit', 133);
    await expect(p1).rejects.toThrow('Embeddings worker crashed — try again');

    expect(mockFork).toHaveBeenCalledTimes(2);
    expect(fakeWorkers[1].postMessage).toHaveBeenCalledWith({ id: 2, type: 'embed', texts: ['b'], modelId: MODEL_ID });
    fakeWorkers[1].emit('message', { id: 2, type: 'result', vectors: [new Float32Array([1])] });
    await expect(p2).resolves.toEqual([new Float32Array([1])]);
  });

  it('the liveness timer starts when a request starts running, not while it waits in the queue', async () => {
    vi.useFakeTimers();
    try {
      const p1 = bridge.embedTextsLocal(['a'], MODEL_ID);
      const p2 = bridge.embedTextsLocal(['b'], MODEL_ID);
      const w = fakeWorkers[0];

      await vi.advanceTimersByTimeAsync(bridge.EMBEDDINGS_REQUEST_TIMEOUT_MS - 1000);
      w.emit('message', { id: 1, type: 'result', vectors: [new Float32Array([1])] });
      await expect(p1).resolves.toBeDefined();

      // p2 has now been alive ~the whole bound, but only just started running.
      await vi.advanceTimersByTimeAsync(bridge.EMBEDDINGS_REQUEST_TIMEOUT_MS - 1000);
      expect(w.kill).not.toHaveBeenCalled();
      w.emit('message', { id: 2, type: 'result', vectors: [new Float32Array([2])] });
      await expect(p2).resolves.toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects pending requests with a readable error when the worker exits, then respawns on the next call', async () => {
    const p = bridge.embedTextsLocal(['x'], MODEL_ID);
    fakeWorkers[0].emit('exit', 1);
    await expect(p).rejects.toThrow('Embeddings worker crashed — try again');

    const p2 = bridge.embedTextsLocal(['y'], MODEL_ID);
    expect(mockFork).toHaveBeenCalledTimes(2);
    fakeWorkers[1].emit('message', { id: 2, type: 'result', vectors: [new Float32Array([1])] });
    await expect(p2).resolves.toEqual([new Float32Array([1])]);
  });

  it('a hung worker (no reply within the per-request bound) is reaped: pending rejects with the recognisable timeout error, the next call respawns', async () => {
    vi.useFakeTimers();
    try {
      const p = bridge.embedTextsLocal(['x'], MODEL_ID);
      void p.catch(() => {}); // keeps the timeout rejection handled while the fake clock advances
      const w = fakeWorkers[0];
      expect(w.kill).not.toHaveBeenCalled();

      // The worker never replies — advance past the per-request liveness bound.
      await vi.advanceTimersByTimeAsync(bridge.EMBEDDINGS_REQUEST_TIMEOUT_MS);

      await expect(p).rejects.toBeInstanceOf(bridge.EmbeddingsTimeoutError);
      await expect(p).rejects.toThrow('Embeddings worker timed out');
      expect(w.kill).toHaveBeenCalledTimes(1);

      // The next call lazily forks a fresh worker (exactly like after a crash).
      const p2 = bridge.embedTextsLocal(['y'], MODEL_ID);
      expect(mockFork).toHaveBeenCalledTimes(2);
      fakeWorkers[1].emit('message', { id: 2, type: 'result', vectors: [new Float32Array([1])] });
      await expect(p2).resolves.toEqual([new Float32Array([1])]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a late exit from the reaped (hung) worker is a no-op — it cannot reject a request riding the fresh worker', async () => {
    vi.useFakeTimers();
    try {
      // The hung request is rejected by the timeout — handled so it doesn't
      // surface an unhandled rejection.
      void bridge.embedTextsLocal(['x'], MODEL_ID).catch(() => {});
      const hung = fakeWorkers[0];
      await vi.advanceTimersByTimeAsync(bridge.EMBEDDINGS_REQUEST_TIMEOUT_MS);
      expect(hung.kill).toHaveBeenCalledTimes(1);

      // The next call forks a fresh worker and posts a new request on it...
      const p2 = bridge.embedTextsLocal(['y'], MODEL_ID);
      expect(mockFork).toHaveBeenCalledTimes(2);

      // ...and only NOW does the reaped worker's `exit` finally arrive.
      hung.emit('exit', 0);

      // The new request survives the stale exit and settles on the new worker.
      fakeWorkers[1].emit('message', { id: 2, type: 'result', vectors: [new Float32Array([1])] });
      await expect(p2).resolves.toEqual([new Float32Array([1])]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a reply within the bound settles the request and cancels its liveness timer (a healthy worker is never reaped)', async () => {
    vi.useFakeTimers();
    try {
      const p = bridge.embedTextsLocal(['x'], MODEL_ID);
      const w = fakeWorkers[0];
      w.emit('message', { id: 1, type: 'result', vectors: [new Float32Array([1])] });
      await expect(p).resolves.toEqual([new Float32Array([1])]);

      // Well past the bound — the settled request's timer must already be gone.
      await vi.advanceTimersByTimeAsync(bridge.EMBEDDINGS_REQUEST_TIMEOUT_MS * 2);

      expect(w.kill).not.toHaveBeenCalled();
      expect(mockFork).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a progress tick re-arms the bound — a slow download that keeps reporting is not reaped, but silence after the last tick still is', async () => {
    vi.useFakeTimers();
    try {
      // The download is still pending when the final timeout below fires —
      // handled so it doesn't surface an unhandled rejection.
      void bridge.requestDownload(MODEL_ID, () => {}).catch(() => {});
      const w = fakeWorkers[0];

      // Just short of the bound, the worker reports progress — the clock resets.
      await vi.advanceTimersByTimeAsync(bridge.EMBEDDINGS_REQUEST_TIMEOUT_MS - 1000);
      w.emit('message', { id: 1, type: 'progress', info: { status: 'download', file: 'model_quantized.onnx', progress: 0.5 } });
      expect(w.kill).not.toHaveBeenCalled();

      // ...but a full bound of further silence from the tick still hangs it.
      await vi.advanceTimersByTimeAsync(bridge.EMBEDDINGS_REQUEST_TIMEOUT_MS);
      expect(w.kill).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('deleteModel posts evict only to an already-running worker, and never forks one on its own', () => {
    bridge.deleteModel(MODEL_ID);
    expect(mockFork).not.toHaveBeenCalled();

    // The request is deliberately never settled — the catch keeps its
    // per-request liveness timer from surfacing an unhandled rejection later.
    void bridge.embedTextsLocal(['z'], MODEL_ID).catch(() => {});
    bridge.deleteModel(MODEL_ID);
    expect(fakeWorkers[0].postMessage).toHaveBeenCalledWith({ type: 'evict', modelId: MODEL_ID });
  });

  it('shutdown reaps the forked worker (hard kill) and rejects in-flight requests', async () => {
    const p = bridge.embedTextsLocal(['x'], MODEL_ID);
    const w = fakeWorkers[0];
    expect(w.kill).not.toHaveBeenCalled();

    bridge.shutdown();

    expect(w.kill).toHaveBeenCalledTimes(1);
    await expect(p).rejects.toThrow('Embeddings worker shut down');
  });

  it('shutdown rejects queued requests too, without forking another worker', async () => {
    const p1 = bridge.embedTextsLocal(['a'], MODEL_ID);
    const p2 = bridge.embedTextsLocal(['b'], MODEL_ID);
    bridge.shutdown();
    await expect(p1).rejects.toThrow('Embeddings worker shut down');
    await expect(p2).rejects.toThrow('Embeddings worker shut down');
    expect(mockFork).toHaveBeenCalledTimes(1);
  });

  it('shutdown is a no-op when the worker was never forked', () => {
    expect(() => bridge.shutdown()).not.toThrow();
    expect(mockFork).not.toHaveBeenCalled();
  });

  it('the next call lazily forks a fresh worker after shutdown', async () => {
    // The in-flight request is rejected by shutdown — handled here so the
    // test doesn't surface an unhandled rejection.
    void bridge.embedTextsLocal(['x'], MODEL_ID).catch(() => {});
    bridge.shutdown();

    const p = bridge.embedTextsLocal(['y'], MODEL_ID);
    expect(mockFork).toHaveBeenCalledTimes(2);
    fakeWorkers[1].emit('message', { id: 2, type: 'result', vectors: [new Float32Array([1])] });
    await expect(p).resolves.toEqual([new Float32Array([1])]);
  });
});
