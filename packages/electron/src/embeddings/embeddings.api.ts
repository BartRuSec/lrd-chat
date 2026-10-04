import { embedMany, type EmbeddingModel } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

/**
 * Embeddings, unlike chat, have exactly one viable provider path in this
 * app: `@ai-sdk/anthropic`'s `embeddingModel()` throws `NoSuchModelError`
 * unconditionally (Anthropic's own API has no embeddings endpoint) — see
 * `node_modules/@ai-sdk/anthropic/dist/index.js`. Callers must never invoke
 * this with an Anthropic connection; `categor:classifySession` /
 * `categor:classifyAll` gate on `apiType === 'openai'` before ever
 * reaching here.
 */
export const buildEmbeddingModel = (apiEndpoint: string, apiKey: string | undefined, model: string): EmbeddingModel => {
  const baseURL = apiEndpoint.replace(/\/+$/, '');
  const provider = createOpenAICompatible({ name: 'lrd-chat-embeddings', baseURL, apiKey });
  return provider.textEmbeddingModel(model);
};

const normalize = (vec: number[]): Float32Array => {
  let sumSquares = 0;
  for (const v of vec) sumSquares += v * v;
  const magnitude = Math.sqrt(sumSquares);
  const out = new Float32Array(vec.length);
  if (magnitude === 0) return out; // defensive — a real embedding model never returns an all-zero vector
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / magnitude;
  return out;
};

/**
 * Embeds a batch of texts in one `embedMany` call, returning unit-normalized
 * vectors — normalizing here (once, at write/compute time) is what lets
 * `classification.embeddingClassifier.ts`'s `cosineSimilarity` be a plain dot product on
 * every comparison instead of re-normalizing on each call.
 *
 * A separate exported function (not inlined in the IPC handler) so it's a
 * seam tests can stub — CI has no live embeddings endpoint to call.
 */
export const embedTexts = async (
  texts: string[],
  config: { apiEndpoint: string; apiKey?: string; model: string },
): Promise<Float32Array[]> => {
  const embeddingModel = buildEmbeddingModel(config.apiEndpoint, config.apiKey, config.model);
  const { embeddings } = await embedMany({ model: embeddingModel, values: texts });
  return embeddings.map(normalize);
};
