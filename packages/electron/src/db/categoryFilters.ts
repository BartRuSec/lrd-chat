import type Database from 'better-sqlite3';
import { buildMatchPredicate, buildLikePattern, isFtsBroken, markFtsBroken } from './ftsSearch.js';

export type CategoryFilterMatchMode = 'all' | 'any';

export interface FilterCategoryConfig {
  id: string;
  phrases: string[];
  matchMode: CategoryFilterMatchMode;
}

/** Normalized dedupe key — phrases match case-insensitively regardless of stored casing. */
const phraseKey = (phrase: string): string => phrase.trim().toLowerCase();

/**
 * Distinct phrases across ALL given categories (deduped by normalized key,
 * first-seen casing kept for building the query). This is what makes the
 * per-message check cost one query with one branch per DISTINCT phrase, not
 * one query per category or per (category, phrase) pair.
 */
export const distinctPhrases = (categories: FilterCategoryConfig[]): string[] => {
  const seen = new Map<string, string>();
  for (const category of categories) {
    for (const phrase of category.phrases) {
      const key = phraseKey(phrase);
      if (key.length === 0) continue; // defensive — empty phrases are trimmed away in setCategoryFilter
      if (!seen.has(key)) seen.set(key, phrase.trim());
    }
  }
  return [...seen.values()];
};

interface PhraseHitRow {
  idx: number;
  hit: number;
}

/**
 * One prepared statement — a `UNION ALL` with one branch per phrase, each
 * branch an `EXISTS(...)` against the session's `messages_fts` content
 * (FTS5 `MATCH` for phrases ≥3 chars, `LIKE` fallback for shorter ones or
 * once the sticky `ftsBroken` flag is set — same split as
 * `ftsSearch.ts`'s `buildMatchPredicate`, shared via `isFtsBroken()`).
 * `idx` in each branch is a JS loop counter (0..n-1), never user text, so it
 * is safe to inline directly.
 *
 * If the statement throws (an FTS runtime error), the retry unit is the
 * WHOLE statement — not a per-branch try/catch: every branch is rebuilt as
 * LIKE and re-run once, and `markFtsBroken()` is called so every later call
 * (this function's and `searchChatContent`'s) skips straight to LIKE.
 *
 * Returns the set of indexes into `phrases` that matched at least once in
 * this session's content.
 */
export const matchedPhraseIndexes = (
  database: Database.Database,
  sessionId: string,
  phrases: string[],
): Set<number> => {
  if (phrases.length === 0) return new Set();

  const prepared = phrases.map((raw) => {
    const predicate = buildMatchPredicate(raw);
    return {
      ftsMatch: predicate?.kind === 'fts' ? predicate.match : null,
      likePattern: predicate?.kind === 'like' ? predicate.pattern : buildLikePattern(raw.trim()),
    };
  });

  const runOnce = (forceLike: boolean): PhraseHitRow[] => {
    const params: Record<string, string> = { sid: sessionId };
    const branches = prepared.map(({ ftsMatch, likePattern }, idx) => {
      const useFts = !forceLike && ftsMatch !== null && !isFtsBroken();
      params[`p${idx}`] = useFts ? (ftsMatch as string) : likePattern;
      return useFts
        ? `SELECT ${idx} AS idx, EXISTS(SELECT 1 FROM messages_fts WHERE session_id = @sid AND messages_fts MATCH @p${idx}) AS hit`
        : `SELECT ${idx} AS idx, EXISTS(SELECT 1 FROM messages_fts WHERE session_id = @sid AND content LIKE @p${idx} ESCAPE '\\') AS hit`;
    });
    const sql = branches.join('\nUNION ALL\n');
    return database.prepare(sql).all(params) as PhraseHitRow[];
  };

  let rows: PhraseHitRow[];
  try {
    rows = runOnce(false);
  } catch {
    markFtsBroken();
    rows = runOnce(true);
  }

  const matched = new Set<number>();
  for (const row of rows) {
    if (row.hit) matched.add(row.idx);
  }
  return matched;
};

/**
 * ALL/ANY + priority selection, from ONE `matchedPhraseIndexes` call.
 * `categoriesInPriorityOrder` must already be filtered to active categories
 * with a non-empty phrase list, in `sort_order ASC, id ASC` order (the
 * existing category display order, reused as filter-evaluation priority).
 *
 * A config with an empty phrase list is explicitly skipped — defense
 * against a vacuous `every([])===true` making an 'all'-mode filter with no
 * phrases match everything.
 *
 * Reused for both the per-message hot path (all active categories) and the
 * bulk "apply to existing" path (a single-element array) — the matching and
 * priority logic lives once.
 */
export const selectMatchingCategory = (
  database: Database.Database,
  sessionId: string,
  categoriesInPriorityOrder: FilterCategoryConfig[],
): string | null => {
  if (categoriesInPriorityOrder.length === 0) return null;
  const phrases = distinctPhrases(categoriesInPriorityOrder);
  if (phrases.length === 0) return null;

  // Every phrase in every category's list is present here by construction
  // (distinctPhrases was built from these same categories), so the lookup
  // below never misses.
  const indexOf = new Map(phrases.map((p, i) => [phraseKey(p), i]));
  const matched = matchedPhraseIndexes(database, sessionId, phrases);

  for (const category of categoriesInPriorityOrder) {
    if (category.phrases.length === 0) continue;
    // -1 (never in `matched`) is an unreachable fallback: every phrase here
    // came from `categoriesInPriorityOrder`, the same input `distinctPhrases`
    // built `indexOf` from.
    const indexes = category.phrases.map((p) => indexOf.get(phraseKey(p)) ?? -1);
    const isMatch =
      category.matchMode === 'all' ? indexes.every((i) => matched.has(i)) : indexes.some((i) => matched.has(i));
    if (isMatch) return category.id;
  }
  return null;
};
