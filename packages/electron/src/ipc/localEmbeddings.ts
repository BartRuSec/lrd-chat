import { ipcMain, app, utilityProcess } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { fileURLToPath } from 'url';
import type { ProgressInfo } from '@huggingface/transformers';
import { LOCAL_EMBEDDING_MODELS, EMBED_DOWNLOAD_PROGRESS_CHANNEL } from '@lrdchat/constants';
import type { LocalEmbeddingModelStatus } from '../types.js';
import type { WorkerRequest, WorkerResponse } from '../embeddingsWorkerProtocol.js';

/**
 * Local (Phase 0 spike-verified) embeddings backend — computes vectors
 * on-device via `@huggingface/transformers`, no network call per
 * classification, no chat-connection dependency at all. Counterpart to
 * `ipc/embeddings.ts` (the API-mode backend); `ipc/categories.ts` dispatches
 * between the two based on the `embeddingsProvider` setting.
 *
 * The actual model load/inference (`device: 'cpu'`'s native
 * `onnxruntime-node`, NOT `'wasm'` — the Phase 0 spike found `'wasm'` isn't
 * even an accepted device value once Transformers.js detects a Node
 * runtime) runs in a separate `utilityProcess` (`../embeddingsWorker.ts`),
 * not here — see that file's doc comment for why. This file is the thin
 * bridge: the two pure-filesystem functions (`isModelDownloaded`,
 * `deleteModel`) stay here since they don't need the heavy
 * `@huggingface/transformers` load at all; everything else forwards to the
 * worker over its message port while keeping the exact same function
 * signatures, so `categories.ts` and friends never see the difference.
 *
 * Packaging note (unchanged by this split, still applies to the worker's
 * bundle too): `onnxruntime-node`'s native binary needs BOTH an
 * `asarUnpack` entry (`electron-builder.yml`) and a root `package.json`
 * dependency declaration (electron-builder's dependency walker resolves
 * against the repo root, not `packages/electron/package.json`).
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const getModelsCacheDir = (): string => path.join(app.getPath('userData'), 'models');

/**
 * Cheap on-disk check — does NOT load the model. Transformers.js lays a
 * downloaded model out as `<cacheDir>/<modelId>/onnx/*.onnx` (plus
 * `config.json`/`tokenizer.json` alongside). Checks for the SPECIFIC
 * `dtype: LOCAL_EMBEDDING_DTYPE` ('q8') variant's file (`*_quantized.onnx`),
 * not just any `.onnx` file — an install that only has the full-precision
 * `model.onnx` cached (e.g. from before this file requested a `dtype`) must
 * NOT report "downloaded", or the Download button would show "Downloaded"
 * while the first real embed call silently re-downloads the quantized file
 * it actually needs.
 */
export const isModelDownloaded = (modelId: string): boolean => {
  const onnxDir = path.join(getModelsCacheDir(), modelId, 'onnx');
  if (!fs.existsSync(onnxDir)) return false;
  try {
    return fs.readdirSync(onnxDir).some((f) => f.endsWith('_quantized.onnx'));
  } catch {
    return false;
  }
};

type IdRequest = Extract<WorkerRequest, { id: number }>;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onProgress?: (info: ProgressInfo) => void;
}

let worker: ReturnType<typeof utilityProcess.fork> | null = null;
let nextRequestId = 1;
const pending = new Map<number, PendingRequest>();

/**
 * Lazily forks the embeddings worker on first use (mirrors the old lazy
 * pipeline load). `init` — the model cache dir, which a `utilityProcess`
 * can't get itself via `app.getPath` — is always the first message sent on
 * a fresh worker; Node preserves message order on a port, so every request
 * queued right after it is guaranteed to see the cache dir already set.
 */
const getWorker = (): ReturnType<typeof utilityProcess.fork> => {
  if (worker) return worker;
  const w = utilityProcess.fork(path.join(__dirname, 'embeddingsWorker.js'));
  w.on('message', (message: WorkerResponse) => handleWorkerMessage(message));
  w.on('exit', () => handleWorkerExit(w));
  w.postMessage({ type: 'init', cacheDir: getModelsCacheDir() } satisfies WorkerRequest);
  worker = w;
  return w;
};

/**
 * A native crash in the worker (the whole reason it's a separate process)
 * takes only that process down — `exit` is Electron's clean signal that it
 * happened. Every in-flight request rejects with a readable error instead
 * of hanging forever; the next call lazily forks a fresh worker.
 */
const handleWorkerExit = (exited: ReturnType<typeof utilityProcess.fork>): void => {
  if (worker === exited) worker = null;
  const error = new Error('Embeddings worker crashed — try again');
  for (const request of pending.values()) request.reject(error);
  pending.clear();
};

const handleWorkerMessage = (message: WorkerResponse): void => {
  const request = pending.get(message.id);
  if (!request) return;
  switch (message.type) {
    case 'progress':
      request.onProgress?.(message.info);
      break;
    case 'result':
      pending.delete(message.id);
      request.resolve(message.vectors);
      break;
    case 'done':
      pending.delete(message.id);
      request.resolve(undefined);
      break;
    case 'error':
      pending.delete(message.id);
      request.reject(new Error(message.message));
      break;
  }
};

const sendRequest = <T>(request: IdRequest, onProgress?: (info: ProgressInfo) => void): Promise<T> => {
  const w = getWorker();
  return new Promise<T>((resolve, reject) => {
    pending.set(request.id, { resolve: resolve as (value: unknown) => void, reject, onProgress });
    w.postMessage(request);
  });
};

/**
 * Embeds a batch of texts in one call (mirrors `ipc/embeddings.ts`'s
 * `embedTexts` shape/signature so `categories.ts` can dispatch between the
 * two uniformly). `pooling: 'mean', normalize: true` — the library's own
 * L2-normalization, same math `embeddingClassifier.ts`'s `cosineSimilarity`
 * already assumes every stored vector has had applied. Actually computed in
 * the worker; see its `embedTexts`.
 */
export const embedTextsLocal = (texts: string[], modelId: string): Promise<Float32Array[]> => {
  const id = nextRequestId++;
  return sendRequest<Float32Array[]>({ id, type: 'embed', texts, modelId });
};

/** Explicit, user-triggered download — loads (and caches, in the worker) the pipeline for a model id. */
const requestDownload = (modelId: string, onProgress: (info: ProgressInfo) => void): Promise<void> => {
  const id = nextRequestId++;
  return sendRequest<void>({ id, type: 'download', modelId }, onProgress);
};

/**
 * Frees disk space — removes a downloaded model's cached files entirely and
 * evicts the worker's in-memory pipeline for it (so a later re-download, or
 * a stray classification attempt in flight, never keeps using deleted
 * files). Safe to call on a model that isn't downloaded (no-op); safe to
 * call before the worker has ever been forked (nothing to evict).
 */
export const deleteModel = (modelId: string): void => {
  worker?.postMessage({ type: 'evict', modelId } satisfies WorkerRequest);
  fs.rmSync(path.join(getModelsCacheDir(), modelId), { recursive: true, force: true });
};

export const registerLocalEmbeddingsHandlers = (): void => {
  ipcMain.handle('embed:listModels', (): LocalEmbeddingModelStatus[] =>
    LOCAL_EMBEDDING_MODELS.map((m) => ({ ...m, downloaded: isModelDownloaded(m.id) })),
  );

  ipcMain.handle('embed:isModelReady', (_event, modelId: string): boolean => isModelDownloaded(modelId));

  /**
   * Explicit, user-triggered download (the user's own correction: no silent
   * auto-download on first classification attempt). Loading the pipeline
   * IS the download — the worker caches the result, so the very next
   * `embedTextsLocal` call for this model reuses it instead of reloading.
   */
  ipcMain.handle('embed:downloadModel', async (event, modelId: string): Promise<void> => {
    const send = (payload: { status: string; file?: string; loaded?: number; total?: number }): void => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(EMBED_DOWNLOAD_PROGRESS_CHANNEL, { modelId, ...payload });
      }
    };
    await requestDownload(modelId, (info) => {
      switch (info.status) {
        case 'progress':
          send({ status: info.status, file: info.file, loaded: info.loaded, total: info.total });
          break;
        case 'initiate':
        case 'download':
        case 'done':
          send({ status: info.status, file: info.file });
          break;
        default:
          send({ status: info.status });
      }
    });
    send({ status: 'ready' });
  });

  ipcMain.handle('embed:deleteModel', (_event, modelId: string): void => {
    deleteModel(modelId);
  });
};
