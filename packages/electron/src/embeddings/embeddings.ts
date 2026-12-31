import { defineEvents } from '@lrd-chat/shared/ipc';
import type { EmbeddingsConfig, LocalEmbeddingModelStatus } from '../types.js';
import { resolveApiKey } from '../secrets/secrets.js';
import { embedTexts as embedTextsApi } from './embeddings.api.js';
import { embedTextsLocal, isModelDownloaded, requestDownload, deleteModel, shutdown, EmbeddingsTimeoutError } from './embeddings.local.js';
import { LOCAL_EMBEDDING_DTYPE, LOCAL_EMBEDDING_MODELS } from '@lrd-chat/shared/constants';

/**
 * Entry point — the only file outside `embeddings/` anything may import for
 * embeddings logic. `resolveEmbeddings` (this module's primary job) lives
 * directly here; the two backend implementations it dispatches between stay
 * private. `listLocalEmbeddingModels` is `embed:listModels`'s own
 * orchestration (moved here from `ipc/`); `EMBEDDINGS_EVENTS` is this
 * module's own IPC channel/handler list, registered by `ipc/ipc.registry.ts`
 * (`embed:downloadModel` is the one exception — it needs `event.sender` for
 * progress push, so it stays hand-written there). `shutdown` (the app-quit
 * worker reap) is re-exported for `main.ts`'s `before-quit` cleanup.
 * `EmbeddingsTimeoutError` (the recognisable hung-worker rejection) is
 * re-exported for `classification/classification.ts`'s timeout recognition.
 */

export interface ResolvedEmbeddings {
  /** Becomes the stored `embedding_model` — encodes BOTH model id and provider, since switching either invalidates every cached centroid identically. */
  key: string;
  embed: (texts: string[]) => Promise<Float32Array[]>;
}

/**
 * Resolves which embeddings backend a call should use, or `null` if nothing is usable — the
 * renderer should already be hiding Auto-classify in that case (`CategoryDialog.tsx`); this is
 * the belt-and-suspenders re-check. `'local'` needs a downloaded model; `'api'` needs
 * `apiType === 'openai'` (Anthropic has no embeddings endpoint) plus a non-empty model id.
 */
export const resolveEmbeddings = (config: EmbeddingsConfig): ResolvedEmbeddings | null => {
  const provider = config.embeddingsProvider ?? 'local';
  if (provider === 'local') {
    const modelId = config.localEmbeddingsModelId;
    if (!modelId || !isModelDownloaded(modelId)) return null;
    // Dtype is part of the key — see `LOCAL_EMBEDDING_DTYPE`'s doc comment. Bumping this suffix
    // (e.g. by changing the dtype) invalidates every existing centroid the same way switching
    // model or provider already does, via the same `embedding_model`-mismatch staleness check.
    return { key: `local:${modelId}:${LOCAL_EMBEDDING_DTYPE}`, embed: (texts) => embedTextsLocal(texts, modelId) };
  }
  const model = config.embeddingsModel?.trim();
  if (config.apiType !== 'openai' || !model || !config.apiEndpoint) return null;
  const { apiEndpoint, apiKey, apiKeyExpression } = config;
  return {
    key: `api:${model}`,
    // The key is resolved per call (an expression may point at a rotating file).
    embed: async (texts) =>
      embedTextsApi(texts, { apiEndpoint, apiKey: await resolveApiKey({ apiKey, apiKeyExpression }), model }),
  };
};

export { isModelDownloaded, requestDownload, deleteModel, shutdown, EmbeddingsTimeoutError };

/** The `embed:listModels` shape: every known local model, annotated with whether it's downloaded. */
export const listLocalEmbeddingModels = (): LocalEmbeddingModelStatus[] =>
  LOCAL_EMBEDDING_MODELS.map((m) => ({ ...m, downloaded: isModelDownloaded(m.id) }));

export const EMBEDDINGS_EVENTS = defineEvents([
  { channel: 'embed:listModels', handler: listLocalEmbeddingModels },
  { channel: 'embed:deleteModel', handler: deleteModel },
]);
