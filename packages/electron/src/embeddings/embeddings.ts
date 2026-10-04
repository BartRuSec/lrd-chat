import type { EmbeddingsConfig } from '../types.js';
import { embedTexts as embedTextsApi } from './embeddings.api.js';
import { embedTextsLocal, isModelDownloaded } from './embeddings.local.js';
import { LOCAL_EMBEDDING_DTYPE } from '@lrdchat/constants';

/**
 * Entry point — the only file outside `embeddings/` anything may import for
 * embeddings logic. `resolveEmbeddings` (this module's primary job) lives
 * directly here; the two backend implementations it dispatches between stay
 * private.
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
  const { apiEndpoint, apiKey } = config;
  return { key: `api:${model}`, embed: (texts) => embedTextsApi(texts, { apiEndpoint, apiKey, model }) };
};

export { isModelDownloaded, requestDownload, deleteModel } from './embeddings.local.js';
