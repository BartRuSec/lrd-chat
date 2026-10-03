import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

let tmpDir: string;

const mockIpcMain = { handle: vi.fn() };

/**
 * One fake worker per `utilityProcess.fork()` call, tracked in order so a
 * test can reach "the worker the bridge just forked" (`fakeWorkers[0]`) and
 * drive its `message`/`exit` events manually — there's no real utility
 * process under Vitest. Shaped like the subset of `UtilityProcess` the
 * bridge actually uses (`postMessage`, `on('message'|'exit', ...)`).
 */
interface FakeWorker {
  postMessage: ReturnType<typeof vi.fn>;
  on: (event: string, cb: (...args: unknown[]) => void) => void;
  emit: (event: string, ...args: unknown[]) => void;
}
let fakeWorkers: FakeWorker[] = [];
const createFakeWorker = (): FakeWorker => {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    postMessage: vi.fn(),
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
  ipcMain: mockIpcMain,
  // `getModelsCacheDir()` joins this with 'models' — tests seed/inspect
  // files under `<tmpDir>/models/...` accordingly.
  app: { getPath: vi.fn(() => tmpDir) },
  utilityProcess: { fork: mockFork },
}));

// Not exercised here — `isModelDownloaded`/`deleteModel` are pure filesystem
// logic, and `embedTextsLocal`/the real pipeline load were already verified
// against the real library in the Phase 0 packaged-build spike (see the
// plan). Stubbed only so the module imports cleanly.
vi.mock('@huggingface/transformers', () => ({
  pipeline: vi.fn(),
  env: {},
}));

const { isModelDownloaded, deleteModel, registerLocalEmbeddingsHandlers } = await import('./localEmbeddings.js');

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

describe('localEmbeddings — filesystem-based model management', () => {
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

  describe('IPC handlers', () => {
    beforeEach(() => {
      registerLocalEmbeddingsHandlers();
    });

    const getHandler = (channel: string) => mockIpcMain.handle.mock.calls.find((c: unknown[]) => c[0] === channel)?.[1];

    it('embed:listModels annotates the curated list with real download state', () => {
      seedDownloaded(MODEL_ID);
      const handler = getHandler('embed:listModels');
      const result = handler() as Array<{ id: string; downloaded: boolean }>;

      const entry = result.find((m) => m.id === MODEL_ID);
      expect(entry?.downloaded).toBe(true);
      expect(result.some((m) => m.id !== MODEL_ID && m.downloaded === false)).toBe(true);
    });

    it('embed:isModelReady reflects on-disk state for one model id', () => {
      const handler = getHandler('embed:isModelReady');
      expect(handler({}, MODEL_ID)).toBe(false);

      seedDownloaded(MODEL_ID);
      expect(handler({}, MODEL_ID)).toBe(true);
    });

    it('embed:deleteModel removes the model from disk', () => {
      seedDownloaded(MODEL_ID);
      const handler = getHandler('embed:deleteModel');

      handler({}, MODEL_ID);

      expect(isModelDownloaded(MODEL_ID)).toBe(false);
    });
  });

  /**
   * `embedTextsLocal`/`deleteModel` forward to a `utilityProcess` worker now
   * instead of loading the pipeline in-process — see `getWorker` in
   * `localEmbeddings.ts`. Each test here re-imports the module fresh
   * (`vi.resetModules()`) so the module-level `worker`/`pending` singleton
   * never leaks between tests; `isModelDownloaded`/`deleteModel`'s own
   * filesystem behavior is already covered above, so this block only
   * exercises the worker protocol (fork, init ordering, id correlation,
   * progress forwarding, crash → reject → respawn).
   */
  describe('embeddings worker bridge', () => {
    let bridge: typeof import('./localEmbeddings.js');

    beforeEach(async () => {
      vi.resetModules();
      bridge = await import('./localEmbeddings.js');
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

    it('correlates concurrent requests by id on one shared worker, replies arriving out of order', async () => {
      const p1 = bridge.embedTextsLocal(['a'], MODEL_ID);
      const p2 = bridge.embedTextsLocal(['b'], MODEL_ID);
      expect(mockFork).toHaveBeenCalledTimes(1);

      const w = fakeWorkers[0];
      w.emit('message', { id: 2, type: 'result', vectors: [new Float32Array([9])] });
      w.emit('message', { id: 1, type: 'result', vectors: [new Float32Array([8])] });

      await expect(p1).resolves.toEqual([new Float32Array([8])]);
      await expect(p2).resolves.toEqual([new Float32Array([9])]);
    });

    it('forwards embed:downloadModel progress to the renderer channel and sends ready at the end', async () => {
      bridge.registerLocalEmbeddingsHandlers();
      const handler = mockIpcMain.handle.mock.calls.find((c: unknown[]) => c[0] === 'embed:downloadModel')?.[1];
      const sent: unknown[] = [];
      const fakeEvent = { sender: { isDestroyed: () => false, send: (_channel: string, payload: unknown) => sent.push(payload) } };

      const handlerPromise = handler(fakeEvent, MODEL_ID);
      const w = fakeWorkers[0];
      const downloadCall = w.postMessage.mock.calls.find((c: unknown[]) => (c[0] as { type: string }).type === 'download');
      const downloadMsg = downloadCall?.[0] as { id: number };
      w.emit('message', { id: downloadMsg.id, type: 'progress', info: { status: 'progress', file: 'model.onnx', loaded: 10, total: 100 } });
      w.emit('message', { id: downloadMsg.id, type: 'done' });
      await handlerPromise;

      expect(sent).toEqual([
        { modelId: MODEL_ID, status: 'progress', file: 'model.onnx', loaded: 10, total: 100 },
        { modelId: MODEL_ID, status: 'ready' },
      ]);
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

    it('deleteModel posts evict only to an already-running worker, and never forks one on its own', () => {
      bridge.deleteModel(MODEL_ID);
      expect(mockFork).not.toHaveBeenCalled();

      void bridge.embedTextsLocal(['z'], MODEL_ID);
      bridge.deleteModel(MODEL_ID);
      expect(fakeWorkers[0].postMessage).toHaveBeenCalledWith({ type: 'evict', modelId: MODEL_ID });
    });
  });
});
