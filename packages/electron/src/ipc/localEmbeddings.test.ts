import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

let tmpDir: string;

const mockIpcMain = { handle: vi.fn() };

vi.mock('electron', () => ({
  ipcMain: mockIpcMain,
  // `getModelsCacheDir()` joins this with 'models' — tests seed/inspect
  // files under `<tmpDir>/models/...` accordingly.
  app: { getPath: vi.fn(() => tmpDir) },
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
  fs.writeFileSync(path.join(onnxDir, 'model.onnx'), 'fake-onnx-bytes');
}

describe('localEmbeddings — filesystem-based model management', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-local-embeddings-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('isModelDownloaded', () => {
    it('false when nothing has been downloaded', () => {
      expect(isModelDownloaded(MODEL_ID)).toBe(false);
    });

    it('true once at least one .onnx file exists under <cacheDir>/<modelId>/onnx', () => {
      seedDownloaded(MODEL_ID);
      expect(isModelDownloaded(MODEL_ID)).toBe(true);
    });

    it('false when the onnx dir exists but has no .onnx file in it (e.g. an interrupted download)', () => {
      const onnxDir = path.join(tmpDir, 'models', MODEL_ID, 'onnx');
      fs.mkdirSync(onnxDir, { recursive: true });
      fs.writeFileSync(path.join(onnxDir, 'config.json'), '{}');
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
});
