import type Database from 'better-sqlite3';
import type { SessionSearchHit } from '../types.js';

/**
 * Chat content search over the `messages_fts` FTS5 shadow table (schema v9).
 *
 * The table holds ONLY user/assistant rows (populated in `db.addMessage`
 * with a role guard, backfilled by the v8→v9 migration), so no role
 * predicate is needed in any query here.
 *
 * Matching: the whole trimmed query is one double-quoted FTS5 string
 * literal — with the `trigram` tokenizer that is a case-insensitive
 * substring (phrase = adjacency). Queries shorter than 3 characters
 * cannot use the trigram index and fall back to `LIKE '%…%'` over the same
 * table. If the FTS engine ever throws at runtime, the failing call
 * degrades in place to LIKE and every later call skips FTS entirely
 * (one-shot `ftsBroken` flag) — a search never crashes the app.
 */

export type MatchPredicate =
  | { kind: 'fts'; match: string }
  | { kind: 'like'; pattern: string };

/** Escapes the LIKE wildcards (`\` first, then `%` and `_`). */
const escapeLike = (raw: string): string => raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);

/** `'%<escaped query>%'` — a case-insensitive substring pattern. */
export const buildLikePattern = (raw: string): string => `%${escapeLike(raw)}%`;

/**
 * Chooses the matching mechanism for a raw query.
 * - empty (after trim) → null (nothing to search)
 * - 1–2 chars → LIKE (trigrams need at least 3 chars)
 * - ≥ 3 chars → FTS5: the whole query as ONE double-quoted string literal
 *   (every `"` inside is doubled — the only escaping a string literal
 *   needs; all other characters are literal inside it).
 */
export const buildMatchPredicate = (rawQuery: string): MatchPredicate | null => {
  const raw = rawQuery.trim();
  if (!raw) return null;
  if (raw.length <= 2) return { kind: 'like', pattern: buildLikePattern(raw) };
  return { kind: 'fts', match: `"${raw.split('"').join('""')}"` };
};

/**
 * A plain-text window of `content` around the first case-insensitive
 * occurrence of `query` (radius 40 by default), `…`-clipped at each side
 * that was cut. No match (or empty query) → null. Plain text only — no
 * HTML markers, so the GUI can render it as-is.
 */
export const buildSnippet = (content: string, query: string, radius = 40): string | null => {
  const q = query.trim();
  if (!q) return null;
  const idx = content.toLowerCase().indexOf(q.toLowerCase());
  if (idx === -1) return null;
  const start = Math.max(0, idx - radius);
  const end = Math.min(content.length, idx + q.length + radius);
  return (start > 0 ? '…' : '') + content.slice(start, end) + (end < content.length ? '…' : '');
};

interface SearchCountRow {
  sessionId: string;
  n: number;
}

interface SearchContentRow {
  sessionId: string;
  content: string;
}

/**
 * Joins the per-session match counts with the first matching row per
 * session (rows arrive `ORDER BY rowid` = insertion order) and builds the
 * hits. A session with counts but no row inside the 500-row snippet window
 * gets `snippet: null`. Output order follows `counts`.
 */
export const groupSearchResults = (
  counts: SearchCountRow[],
  rows: SearchContentRow[],
  query: string,
): SessionSearchHit[] =>
  counts.map((count) => {
    const row = rows.find((r) => r.sessionId === count.sessionId);
    return {
      sessionId: count.sessionId,
      matchCount: count.n,
      snippet: row ? buildSnippet(row.content, query) : null,
    };
  });

const FTS_COUNT_SQL = `
  SELECT session_id AS sessionId, COUNT(*) AS n
  FROM messages_fts
  WHERE messages_fts MATCH ?
  GROUP BY session_id
`;

const FTS_ROWS_SQL = `
  SELECT session_id AS sessionId, content
  FROM messages_fts
  WHERE messages_fts MATCH ?
  ORDER BY rowid ASC
  LIMIT 500
`;

const LIKE_COUNT_SQL = `
  SELECT session_id AS sessionId, COUNT(*) AS n
  FROM messages_fts
  WHERE content LIKE ? ESCAPE '\\'
  GROUP BY session_id
`;

const LIKE_ROWS_SQL = `
  SELECT session_id AS sessionId, content
  FROM messages_fts
  WHERE content LIKE ? ESCAPE '\\'
  ORDER BY rowid ASC
  LIMIT 500
`;

/**
 * One-shot degradation flag (L-9): once any FTS query throws, every later
 * call goes straight to the LIKE path. Reset between tests via
 * `resetFtsBrokenForTests()` (same seam pattern as `setDbPathForTests`).
 *
 * Exposed via `isFtsBroken()`/`markFtsBroken()` so `categoryFilters.ts` (the
 * keyword-filter matcher) shares this exact same sticky state — an FTS
 * failure from either code path degrades both, rather than each keeping its
 * own independent flag.
 */
let ftsBroken = false;

/** Test-only seam — resets the sticky FTS-failure flag between tests. */
export function resetFtsBrokenForTests(): void {
  ftsBroken = false;
}

/** Whether the sticky FTS-failure flag is set (see `ftsBroken` above). */
export function isFtsBroken(): boolean {
  return ftsBroken;
}

/** Sets the sticky FTS-failure flag — called once any FTS query throws. */
export function markFtsBroken(): void {
  ftsBroken = true;
}

const runQueries = (
  database: Database.Database,
  countSql: string,
  rowsSql: string,
  param: string,
  trimmed: string,
): SessionSearchHit[] => {
  const counts = database.prepare(countSql).all(param) as SearchCountRow[];
  const rows = database.prepare(rowsSql).all(param) as SearchContentRow[];
  return groupSearchResults(counts, rows, trimmed);
};

/**
 * Searches all sessions for the query in indexed (user/assistant) message
 * content and returns one hit per matching session. Synchronous — the DB is
 * a synchronous singleton and the query rides the `session:search` invoke.
 */
export const searchChatContent = (
  database: Database.Database,
  rawQuery: string,
): SessionSearchHit[] => {
  const trimmed = rawQuery.trim();
  const predicate = buildMatchPredicate(trimmed);
  if (!predicate) return [];
  if (predicate.kind === 'fts' && !ftsBroken) {
    try {
      return runQueries(database, FTS_COUNT_SQL, FTS_ROWS_SQL, predicate.match, trimmed);
    } catch {
      // One-shot degradation: THIS call retries with LIKE (below) and every
      // later call skips FTS entirely. Never a crash.
      ftsBroken = true;
    }
  }
  const pattern = predicate.kind === 'like' ? predicate.pattern : buildLikePattern(trimmed);
  return runQueries(database, LIKE_COUNT_SQL, LIKE_ROWS_SQL, pattern, trimmed);
};
