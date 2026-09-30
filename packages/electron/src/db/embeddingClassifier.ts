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
 * Plain dot product — both operands are already unit-normalized by the time
 * they get here, so this IS cosine similarity without redoing the
 * normalization on every comparison. The session side is normalized at
 * embed time (`embedTexts`/`embedTextsLocal`); the category side stores a
 * raw running SUM, not a pre-normalized centroid (so a session leaving a
 * category can be subtracted back out exactly), and is normalized once, at
 * READ time, in `db.getActiveClassifiableCategories`.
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
 * Every category's raw similarity score against a session, best first. Ties
 * (equal score) keep `categories`' input order — callers must pass it
 * pre-sorted `sort_order ASC, id ASC` (today's category display/priority
 * order). Exposed separately from `pickBestCategory` so callers can log the
 * full ranking (e.g. to see WHY a session didn't clear the floor/margin bar —
 * `pickBestCategory` itself only ever returns a match or `null`, discarding
 * the scores on a reject).
 */
export const scoreCategories = (
  sessionVector: Float32Array,
  categories: ClassifiableCategory[],
): Array<{ categoryId: string; score: number }> =>
  categories
    .map((category) => ({ categoryId: category.id, score: cosineSimilarity(sessionVector, category.embedding) }))
    .sort((a, b) => b.score - a.score);

/**
 * Picks the best-matching category for a session's embedding, or `null` if
 * none clears the bar.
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
  const ranked = scoreCategories(sessionVector, categories);
  const [best, second] = ranked;
  if (!best) return null;

  const margin = second ? best.score - second.score : Infinity;
  if (best.score < EMBEDDING_MATCH_FLOOR || margin < EMBEDDING_MATCH_MARGIN) {
    return null;
  }
  return { categoryId: best.categoryId, score: best.score, runnerUp: second };
};
