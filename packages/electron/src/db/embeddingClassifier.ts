import { EMBEDDING_MATCH_FLOOR, EMBEDDING_MATCH_MARGIN } from '@lrdchat/constants';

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

/**
 * Plain dot product — both vectors are normalized to unit length at write
 * time (`embedTexts` in `../ipc/embeddings.ts`), so this IS cosine
 * similarity, without redoing the normalization on every comparison.
 */
export const cosineSimilarity = (a: Float32Array, b: Float32Array): number => {
  let sum = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) sum += a[i] * b[i];
  return sum;
};

/**
 * The text embedded for a CATEGORY — name is always present; description is
 * an optional extra signal appended when the user provided one. A specific
 * description (e.g. "client emails, inbox triage — not Slack or chat app
 * questions") is what lets a category with a broad-sounding name still stay
 * distinct from unrelated ones (see the floor+margin rule below).
 */
export const categoryEmbeddingText = (name: string, description: string): string =>
  `Chats about: ${name}.${description.trim() ? ` ${description.trim()}` : ''}`;

/** Caps the session text so token cost stays bounded and the exchange (not the category list) stays the dominant signal. */
const SESSION_TEXT_CHAR_CAP = 1500;

/** The text embedded for a SESSION — its first user message + first assistant reply, capped. */
export const sessionEmbeddingText = (userMsg: string, assistantMsg: string): string =>
  `User: ${userMsg}\nAssistant: ${assistantMsg}`.slice(0, SESSION_TEXT_CHAR_CAP);

/**
 * Picks the best-matching category for a session's embedding, or `null` if
 * none clears the bar. Ties (equal score) broken by array order — callers
 * must pass `categories` pre-sorted `sort_order ASC, id ASC` (today's
 * category display/priority order).
 *
 * Deliberately a FLOOR + MARGIN rule, not a single absolute threshold: an
 * absolute floor alone reintroduces the exact failure the embedding
 * classifier replaced the keyword filter to fix — an overly-broad category
 * sits moderately close to everything, so an absolute threshold lets it win
 * everything again. The margin requirement specifically defeats that: a
 * too-broad category drags its runner-up's score up with it, collapsing the
 * margin, so the session correctly stays uncategorized instead of being
 * force-assigned to a poor fit.
 */
export const pickBestCategory = (
  sessionVector: Float32Array,
  categories: ClassifiableCategory[],
): BestCategoryMatch | null => {
  if (categories.length === 0) return null;

  let best: { categoryId: string; score: number } | null = null;
  let runnerUp: { categoryId: string; score: number } | null = null;
  for (const category of categories) {
    const score = cosineSimilarity(sessionVector, category.embedding);
    if (!best || score > best.score) {
      runnerUp = best;
      best = { categoryId: category.id, score };
    } else if (!runnerUp || score > runnerUp.score) {
      runnerUp = { categoryId: category.id, score };
    }
  }
  if (!best) return null;

  const margin = runnerUp ? best.score - runnerUp.score : Infinity;
  if (best.score < EMBEDDING_MATCH_FLOOR || margin < EMBEDDING_MATCH_MARGIN) {
    return null;
  }
  return { categoryId: best.categoryId, score: best.score, runnerUp: runnerUp ?? undefined };
};
