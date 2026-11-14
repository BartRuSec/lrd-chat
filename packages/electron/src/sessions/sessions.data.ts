import { getDb } from '../db/db.js';
import { withTransaction } from '../db/transaction.js';
import type { Session } from '../types.js';
import type { SessionRow } from './sessions.types.js';

/**
 * Entry point — persistence for the `sessions` table. The only file outside
 * this module anyone (including `classification/`'s documented exceptions)
 * may import for sessions persistence.
 */

const rowToSession = (row: SessionRow): Session => ({
  id: row.id,
  name: row.name,
  model: row.model,
  systemPrompt: row.system_prompt ?? '',
  categoryId: row.category_id ?? null,
  pinned: row.pinned === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const createSession = (session: Omit<Session, 'createdAt' | 'updatedAt' | 'categoryId' | 'pinned'>): Session => {
  const now = Date.now();
  const db = getDb();
  // Top of the list: below the current minimum (0 for the first session).
  // Values drift negative over the app's life — intentional, harmless
  // (order is by value, unbounded INTEGER); every drag rewrites 0..n-1.
  const minRow = db.prepare('SELECT MIN(sort_order) AS min_so FROM sessions').get() as { min_so: number | null };
  const sortOrder = minRow.min_so === null ? 0 : minRow.min_so - 1;
  const stmt = db.prepare(`
    INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    session.id,
    session.name,
    session.model,
    session.systemPrompt || null,
    now,
    now,
    sortOrder
  );
  // New sessions always start at the top level — assignment is menu-only
  // (`setSessionCategoryRow`), so the column is not part of the input.
  return { ...session, categoryId: null, pinned: false, createdAt: now, updatedAt: now };
};

/** Transaction-naive: just the `sessions` row. `sessions.ts`'s `deleteSession` wraps this together
 *  with `messages.ts`'s `deleteFtsForSession` in one transaction (cascades remove messages/attachments). */
export const deleteSessionRow = (id: string): void => {
  getDb().prepare('DELETE FROM sessions WHERE id = ?').run(id);
};

/**
 * The `rowid` of a message within its session, or null if the message isn't a
 * member of that session. `sessions.ts`'s `forkSession` uses it to locate the
 * fork anchor before handing the range to `messages.ts`'s
 * `getMessageIdsFromAnchor`. Transaction-naive.
 */
export const getMessageRowIdInSession = (messageId: string, sessionId: string): number | null => {
  const row = getDb()
    .prepare('SELECT rowid AS rid FROM messages WHERE id = ? AND session_id = ?')
    .get(messageId, sessionId) as { rid: number } | undefined;
  return row ? row.rid : null;
};

export const renameSession = (id: string, name: string): void => {
  const db = getDb();
  const stmt = db.prepare('UPDATE sessions SET name = ?, updated_at = ? WHERE id = ?');
  stmt.run(name, Date.now(), id);
};

export const getSession = (id: string): Session | null => {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM sessions WHERE id = ?');
  const row = stmt.get(id) as SessionRow | undefined;
  return row ? rowToSession(row) : null;
};

export const getAllSessions = (): Session[] => {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM sessions ORDER BY sort_order ASC, id ASC');
  return (stmt.all() as SessionRow[]).map(rowToSession);
};

/**
 * Rewrites `sort_order` over the provided ids (index = list position,
 * top-first). Only the provided ids are rewritten — omitted sessions (only
 * the hidden pending "New Chat" can be omitted; its negative sort_order
 * keeps it ahead of the 0..n-1 block) keep their stored value. Every
 * provided id must exist: the unknown-id check is a PRE-CHECK before
 * the transaction, so on failure nothing is written and the order is simply
 * untouched (there is no rollback to speak of).
 */
export const reorderSessions = (orderedIds: string[]): void => {
  const db = getDb();
  const stored = (db.prepare('SELECT id FROM sessions').all() as Array<{ id: string }>).map((r) => r.id);
  const storedSet = new Set(stored);
  for (const id of orderedIds) {
    if (!storedSet.has(id)) throw new Error(`reorderSessions: unknown session id '${id}'`);
  }
  withTransaction(db, () => {
    const stmt = db.prepare('UPDATE sessions SET sort_order = ? WHERE id = ?');
    orderedIds.forEach((id, index) => stmt.run(index, id));
  });
};

/**
 * Assigns a session to a category (`null` = top level) and returns the
 * refreshed session. Exactly one category per session — the single-column
 * UPDATE clears the previous assignment by construction. Deliberately no
 * `updated_at` bump: assignment is not activity. `sort_order` is a single
 * flat counter across ALL sessions (matches `createSession`/
 * `reorderSessions`/`getAllSessions`'s `ORDER BY sort_order`), so the moved
 * session is placed at the global MAX + 1 or MIN - 1 — never scoped to the
 * destination category, or it can collide with an unrelated session that
 * already holds that same per-category-relative value.
 *
 * `position` (default `'end'`) controls where within the destination list —
 * top-level or the category — the session lands:
 * - `'end'` (default): appended after everything else.
 * - `'start'`: the manual/menu "Move to category" path and the embedding
 *   auto-classification path (classification's
 *   `commitAutoClassification`/`commitAutoClassifications`) — placed first,
 *   the same MIN - 1 convention `createSession` already uses for a
 *   brand-new session, so a session the user is newly seeing land in this
 *   category surfaces at the top rather than getting buried under existing
 *   ones.
 *
 * Transaction-naive — no multi-statement atomicity requirement beyond what
 * SQLite's single-statement guarantees already give.
 */
export const setSessionCategoryRow = (
  sessionId: string,
  categoryId: string | null,
  position: 'start' | 'end' = 'end',
): Session => {
  const db = getDb();
  const sessionRow = db.prepare('SELECT id FROM sessions WHERE id = ?').get(sessionId);
  if (!sessionRow) throw new Error(`setSessionCategoryRow: unknown session id '${sessionId}'`);
  if (categoryId !== null) {
    const catRow = db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId);
    if (!catRow) throw new Error(`setSessionCategoryRow: unknown category id '${categoryId}'`);
  }
  const orderRow =
    position === 'start'
      ? (db.prepare('SELECT COALESCE(MIN(sort_order), 1) - 1 AS so FROM sessions').get() as { so: number })
      : (db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS so FROM sessions').get() as { so: number });
  // Placing a chat in a category takes it out of the pinned block (pinned lives at root).
  db.prepare('UPDATE sessions SET category_id = ?, sort_order = ?, pinned = CASE WHEN ? IS NULL THEN pinned ELSE 0 END WHERE id = ?').run(categoryId, orderRow.so, categoryId, sessionId);
  const refreshed = getSession(sessionId);
  if (!refreshed) throw new Error(`setSessionCategoryRow: session '${sessionId}' vanished before refresh`);
  return refreshed;
};

/**
 * Pin / unpin. Pinning also clears the category (pinned chats live at root) and places the chat at
 * the start of the order, so it lands at the top of the pinned block; unpinning leaves it at the
 * top of the unpinned root list.
 */
export const setSessionPinnedRow = (sessionId: string, pinned: boolean): Session => {
  const db = getDb();
  const sessionRow = db.prepare('SELECT id FROM sessions WHERE id = ?').get(sessionId);
  if (!sessionRow) throw new Error(`setSessionPinnedRow: unknown session id '${sessionId}'`);
  const orderRow = db.prepare('SELECT COALESCE(MIN(sort_order), 1) - 1 AS so FROM sessions').get() as { so: number };
  if (pinned) {
    db.prepare('UPDATE sessions SET pinned = 1, category_id = NULL, sort_order = ? WHERE id = ?').run(orderRow.so, sessionId);
  } else {
    db.prepare('UPDATE sessions SET pinned = 0, sort_order = ? WHERE id = ?').run(orderRow.so, sessionId);
  }
  const refreshed = getSession(sessionId);
  if (!refreshed) throw new Error(`setSessionPinnedRow: session '${sessionId}' vanished before refresh`);
  return refreshed;
};

/**
 * Classification read exception (see `classification/AGENTS.md`): a single session's
 * `category_id` — the guard read `commitAutoClassification` runs before assigning. Returns `null`
 * both when the session row is absent and when it's uncategorized (the two are indistinguishable
 * here, and both mean "not already categorized" from the guard's point of view).
 */
export const getSessionCategoryId = (sessionId: string): string | null => {
  const row = getDb()
    .prepare('SELECT category_id FROM sessions WHERE id = ?')
    .get(sessionId) as { category_id: string | null } | undefined;
  return row ? row.category_id : null;
};

/** The ids of every session assigned to a category — used by `categories.ts`'s `deleteCategory('with-sessions')`. */
export const getSessionIdsByCategory = (categoryId: string): string[] =>
  (getDb().prepare('SELECT id FROM sessions WHERE category_id = ?').all(categoryId) as Array<{ id: string }>).map((r) => r.id);

/** How many sessions currently sit in a category — used by `sessions.category.ts` to decide whether a move needs an exact fold/unfold or a bounded-sample background rebuild. */
export const getSessionCountInCategory = (categoryId: string): number =>
  (getDb().prepare('SELECT COUNT(*) AS n FROM sessions WHERE category_id = ?').get(categoryId) as { n: number }).n;

/**
 * Classification read exception (see `classification/AGENTS.md`): a category's member session
 * ids, most-recently-active first (by last message), bounded to `limit` — for centroid member
 * sampling. INNER join, deliberately not LEFT: a session with no messages yet has nothing to
 * embed and shouldn't crowd a real member out of the window.
 */
export const getRecentSessionIdsInCategory = (categoryId: string, limit: number): string[] =>
  (
    getDb()
      .prepare(
        `
      SELECT s.id AS id
      FROM sessions s
      JOIN (SELECT session_id, MAX(created_at) AS last_activity FROM messages GROUP BY session_id) m
        ON m.session_id = s.id
      WHERE s.category_id = ?
      ORDER BY m.last_activity DESC
      LIMIT ?
    `,
      )
      .all(categoryId, limit) as Array<{ id: string }>
  ).map((r) => r.id);

/**
 * Classification read exception: the same member-session-id query as `getRecentSessionIdsInCategory`,
 * across several categories at once (each row keeps its own `categoryId`) — for calibration's
 * per-category member sampling, which needs one query instead of one per category.
 */
export const getRecentSessionIdsInCategories = (categoryIds: string[]): Array<{ id: string; categoryId: string }> => {
  const placeholders = categoryIds.map(() => '?').join(',');
  return getDb()
    .prepare(
      `
      SELECT s.id AS id, s.category_id AS categoryId
      FROM sessions s
      JOIN (SELECT session_id, MAX(created_at) AS last_activity FROM messages GROUP BY session_id) m
        ON m.session_id = s.id
      WHERE s.category_id IN (${placeholders})
      ORDER BY m.last_activity DESC
    `,
    )
    .all(...categoryIds) as Array<{ id: string; categoryId: string }>;
};

/**
 * Classification read exception: ids of every currently-unassigned session, oldest-activity-first
 * (`COALESCE(last message, session creation)`), optionally capped. LEFT join, deliberately not
 * INNER: a session with no messages yet still needs to surface here so "Autoclassify" reports it
 * as checked (even though it can never match) — the caller fetches text separately and filters.
 */
export const getUnassignedSessionIds = (limit?: number): string[] => {
  const limitClause = typeof limit === 'number' ? 'LIMIT @limit' : '';
  return (
    getDb()
      .prepare(
        `
      SELECT s.id AS id
      FROM sessions s
      LEFT JOIN (SELECT session_id, MAX(created_at) AS last_activity FROM messages GROUP BY session_id) m
        ON m.session_id = s.id
      WHERE s.category_id IS NULL
      ORDER BY COALESCE(m.last_activity, s.created_at) ASC
      ${limitClause}
    `,
      )
      .all(typeof limit === 'number' ? { limit } : {}) as Array<{ id: string }>
  ).map((r) => r.id);
};
