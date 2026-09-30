import { ipcMain, app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { pipeline, env, type FeatureExtractionPipeline, type ProgressInfo } from '@huggingface/transformers';
import { LOCAL_EMBEDDING_MODELS, EMBED_DOWNLOAD_PROGRESS_CHANNEL } from '@lrdchat/constants';
import type { LocalEmbeddingModelStatus } from '../types.js';

/**
 * Local (Phase 0 spike-verified) embeddings backend — computes vectors
 * on-device via `@huggingface/transformers`, no network call per
 * classification, no chat-connection dependency at all. Counterpart to
 * `ipc/embeddings.ts` (the API-mode backend); `ipc/categories.ts` dispatches
 * between the two based on the `embeddingsProvider` setting.
 *
 * `device: 'cpu'` (native `onnxruntime-node`), NOT `'wasm'` — the Phase 0
 * spike found `'wasm'` isn't even an accepted device value once
 * Transformers.js detects a Node runtime (true for Electron's main process
 * in either bundle), regardless of which package entry point is imported.
 * See the plan (`dobrze-to-teraz-mamy-resilient-seahorse.md`) for the full
 * investigation, the packaged-build verification, and why this needed BOTH
 * an `asarUnpack` entry (`electron-builder.yml`) and a root `package.json`
 * dependency declaration (electron-builder's dependency walker resolves
 * against the repo root, not `packages/electron/package.json`).
 */

function getModelsCacheDir(): string {
  return path.join(app.getPath('userData'), 'models');
}

let cacheDirConfigured = false;
function ensureCacheDirConfigured(): void {
  if (cacheDirConfigured) return;
  env.cacheDir = getModelsCacheDir();
  cacheDirConfigured = true;
}

/**
 * Cheap on-disk check — does NOT load the model. Transformers.js lays a
 * downloaded model out as `<cacheDir>/<modelId>/onnx/*.onnx` (plus
 * `config.json`/`tokenizer.json` alongside); presence of at least one
 * `.onnx` file there is a reliable "fully downloaded" signal without
 * needing to track a separate "download complete" flag ourselves.
 */
export function isModelDownloaded(modelId: string): boolean {
  const onnxDir = path.join(getModelsCacheDir(), modelId, 'onnx');
  if (!fs.existsSync(onnxDir)) return false;
  try {
    return fs.readdirSync(onnxDir).some((f) => f.endsWith('.onnx'));
  } catch {
    return false;
  }
}

// One pipeline instance per model id, loaded at most once and reused for
// every subsequent embed/download call — loading is the expensive step
// (downloads on a cache miss, otherwise reads the ONNX graph from disk).
const pipelines = new Map<string, Promise<FeatureExtractionPipeline>>();

function getPipeline(modelId: string, onProgress?: (info: ProgressInfo) => void): Promise<FeatureExtractionPipeline> {
  ensureCacheDirConfigured();
  let p = pipelines.get(modelId);
  if (!p) {
    p = pipeline('feature-extraction', modelId, {
      device: 'cpu',
      ...(onProgress ? { progress_callback: onProgress } : {}),
    });
    pipelines.set(modelId, p);
  }
  return p;
}

/**
 * Embeds a batch of texts in one call (mirrors `ipc/embeddings.ts`'s
 * `embedTexts` shape/signature so `categories.ts` can dispatch between the
 * two uniformly). `pooling: 'mean', normalize: true` — the library's own
 * L2-normalization, same math `embeddingClassifier.ts`'s `cosineSimilarity`
 * already assumes every stored vector has had applied.
 */
export async function embedTextsLocal(texts: string[], modelId: string): Promise<Float32Array[]> {
  const extractor = await getPipeline(modelId);
  const output = await extractor(texts, { pooling: 'mean', normalize: true });
  const dim = output.dims[output.dims.length - 1];
  const data = output.data as Float32Array;
  return texts.map((_, i) => data.slice(i * dim, (i + 1) * dim));
}

/**
 * Frees disk space — removes a downloaded model's cached files entirely and
 * evicts any in-memory pipeline for it (so a later re-download, or a stray
 * classification attempt in flight, never keeps using deleted files). Safe
 * to call on a model that isn't downloaded (no-op).
 */
export function deleteModel(modelId: string): void {
  pipelines.delete(modelId);
  fs.rmSync(path.join(getModelsCacheDir(), modelId), { recursive: true, force: true });
}

export function registerLocalEmbeddingsHandlers(): void {
  ipcMain.handle('embed:listModels', (): LocalEmbeddingModelStatus[] =>
    LOCAL_EMBEDDING_MODELS.map((m) => ({ ...m, downloaded: isModelDownloaded(m.id) })),
  );

  ipcMain.handle('embed:isModelReady', (_event, modelId: string): boolean => isModelDownloaded(modelId));

  /**
   * Explicit, user-triggered download (the user's own correction: no silent
   * auto-download on first classification attempt). Loading the pipeline
   * IS the download — `getPipeline` caches the result, so the very next
   * `embedTextsLocal` call for this model reuses it instead of reloading.
   */
  ipcMain.handle('embed:downloadModel', async (event, modelId: string): Promise<void> => {
    const send = (payload: { status: string; file?: string; loaded?: number; total?: number }): void => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(EMBED_DOWNLOAD_PROGRESS_CHANNEL, { modelId, ...payload });
      }
    };
    await getPipeline(modelId, (info) => {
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
}
