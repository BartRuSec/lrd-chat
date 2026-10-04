import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

let tmpDir: string;

const mockIpcMain = { handle: vi.fn() };

/** Same fake-worker shape as `embeddings/embeddings.local.test.ts` — needed here only for the
 *  one `embed:downloadModel` test, which exercises the real worker bridge end-to-end through
 *  the registered handler. */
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
  app: { getPath: vi.fn(() => tmpDir) },
  utilityProcess: { fork: mockFork },
}));

const { registerLocalEmbeddingsHandlers } = await import('./localEmbeddings.js');
const { isModelDownloaded } = await import('../embeddings/embeddings.js');

const MODEL_ID = 'Xenova/multilingual-e5-small';

function seedDownloaded(modelId: string): void {
  const onnxDir = path.join(tmpDir, 'models', modelId, 'onnx');
  fs.mkdirSync(onnxDir, { recursive: true });
  fs.writeFileSync(path.join(onnxDir, 'model_quantized.onnx'), 'fake-onnx-bytes');
}

beforeEach(() => {
  vi.clearAllMocks();
  fakeWorkers = [];
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-local-embeddings-ipc-test-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Local Embeddings IPC Handlers', () => {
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

  it('embed:downloadModel forwards worker progress to the renderer channel and sends ready at the end', async () => {
    const handler = getHandler('embed:downloadModel');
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
});
