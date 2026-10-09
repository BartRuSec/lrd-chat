import { EMBEDDING_MATCH_FLOOR, EMBEDDING_MATCH_MARGIN } from '@lrd-chat/shared/constants';

/** A category with its cached embedding, ready for comparison. */
export interface ClassifiableCategory {
  id: string;
  embedding: Float32Array;
}

export interface BestCategoryMatch {
  categoryId: string;
  score: number;
  runnerUp?: { categoryId: string; score: number };
}

/** Plain dot product — both operands are already unit-normalized, so this IS cosine similarity. */
export const cosineSimilarity = (a: Float32Array, b: Float32Array): number => {
  let sum = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) sum += a[i] * b[i];
  return sum;
};

/** Unit-normalizes a vector (no-op, returned as-is, when it's the zero vector). */
export const normalizeVector = (vec: Float32Array): Float32Array => {
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm);
  return norm === 0 ? vec : Float32Array.from(vec, (v) => v / norm);
};

/** Raw sum, not normalized/averaged — `categories.embedding` stores this so a member can be subtracted back out exactly. */
export const sumVectors = (vectors: Float32Array[]): Float32Array => {
  const dim = vectors[0].length;
  const sum = new Float32Array(dim);
  for (const v of vectors) for (let i = 0; i < dim; i++) sum[i] += v[i];
  return sum;
};

/** The text embedded for a CATEGORY — name plus an optional description for extra discriminating signal. */
export const categoryEmbeddingText = (name: string, description: string): string =>
  `Chats about: ${name}.${description.trim() ? ` ${description.trim()}` : ''}`;

/** Caps the session text so token cost stays bounded and the exchange (not the category list) stays the dominant signal. */
const SESSION_TEXT_CHAR_CAP = 1500;

/** The text embedded for a SESSION — its first user message + first assistant reply, capped. */
export const sessionEmbeddingText = (userMsg: string, assistantMsg: string): string =>
  `User: ${userMsg}\nAssistant: ${assistantMsg}`.slice(0, SESSION_TEXT_CHAR_CAP);

/** Local E5 models (`multilingual-e5-*`) score meaningfully better with the `"query: "`/`"passage: "` prefix convention; other models don't use it. */
export const isE5Model = (resolvedKey: string): boolean => /^local:Xenova\/multilingual-e5-/.test(resolvedKey);

/** Applies the E5 `"query: "`/`"passage: "` prefix when `resolvedKey` is an E5 model; passes texts through unchanged otherwise. */
export const withE5Prefix = (resolvedKey: string, kind: 'query' | 'passage', texts: string[]): string[] =>
  isE5Model(resolvedKey) ? texts.map((t) => `${kind}: ${t}`) : texts;

/**
 * Every category's raw similarity score against a session, best first. Ties
 * keep `categories`' input order — callers must pass it pre-sorted
 * `sort_order ASC, id ASC`. Exposed separately from `pickBestCategory` so
 * callers can log the full ranking, not just the winner.
 */
export const scoreCategories = (
  sessionVector: Float32Array,
  categories: ClassifiableCategory[],
): Array<{ categoryId: string; score: number }> =>
  categories
    .map((category) => ({ categoryId: category.id, score: cosineSimilarity(sessionVector, category.embedding) }))
    .sort((a, b) => b.score - a.score);

/**
 * Picks the highest-scoring category for a session, or `null` if none clears
 * the bar. A FLOOR + MARGIN rule, not a single absolute threshold: a floor
 * alone lets an overly-broad category sit moderately close to everything and
 * win by default; the margin requirement catches that (a too-broad category
 * drags its runner-up's score up with it, collapsing the margin). With only
 * one active category there's no runner-up, so `margin` is `Infinity` and
 * only `floor` applies. Both default to the shared constants but can be
 * overridden per user (`EmbeddingsConfig.matchThreshold`/`matchMargin`, set
 * in Settings).
 */
export const pickBestCategory = (
  sessionVector: Float32Array,
  categories: ClassifiableCategory[],
  floor: number = EMBEDDING_MATCH_FLOOR,
  margin: number = EMBEDDING_MATCH_MARGIN,
): BestCategoryMatch | null => {
  const ranked = scoreCategories(sessionVector, categories);
  const [best, second] = ranked;
  if (!best) return null;

  const actualMargin = second ? best.score - second.score : Infinity;
  if (best.score < floor || actualMargin < margin) {
    return null;
  }
  return { categoryId: best.categoryId, score: best.score, runnerUp: second };
};
