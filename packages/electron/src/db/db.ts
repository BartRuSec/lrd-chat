import Database from 'better-sqlite3';
import { app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import type { Session, Category, CategoryContentInput } from '../types.js';
import { MAX_ACTIVE_CLASSIFY_CATEGORIES } from '@lrdchat/constants';
import { initSchema } from './migrate.js';

export { initSchema };

/**
 * `app.getPath('userData')` resolves natively per platform (Windows
 * `%APPDATA%\<app name>`, macOS `~/Library/Application Support/<app name>`,
 * Linux `~/.config/<app name>`) and already includes the app-name segment —
 * no manual path.join with a hardcoded name needed. `packages/electron/package.json`
 * carries `productName` so this resolves to the same folder in dev and in a
 * packaged (DMG/installer) build.
 */
export function getDbDir(): string {
  return app.getPath('userData');
}

export function getDbPath(): string {
  return path.join(getDbDir(), 'lrd-chat.db');
}

let db: Database.Database | null = null;
let activeDbPath: string | null = null;

/**
 * Test seam — redirect the singleton to an alternate file BEFORE the first
 * `getDb()` call (unit tests run against a temp file, never the user DB).
 */
export function setDbPathForTests(p: string): void {
  if (db) throw new Error('setDbPathForTests must be called before the first getDb()');
  activeDbPath = p;
}

export function getDb(): Database.Database {
  if (!db) {
    const dbPath = activeDbPath ?? getDbPath();
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    initSchema(db);
  }
  return db;
}

interface SessionRow {
  id: string;
  name: string;
  model: string;
  system_prompt: string | null;
  category_id: string | null;
  created_at: number;
  updated_at: number;
}

function rowToSession(row: SessionRow): Session {
  return {
    id: row.id,
    name: row.name,
    model: row.model,
    systemPrompt: row.system_prompt ?? '',
    categoryId: row.category_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Row shape for `categories` — exported for `categoryCentroid.ts`, which shares this table. */
export interface CategoryRow {
  id: string;
  name: string;
  sort_order: number;
  /** Persisted collapse state (schema v12): 0 = expanded, 1 = collapsed. */
  collapsed: number;
  /** Optional extra classification signal (schema v5). */
  description: string;
  /** Whether this category participates in auto-classification (schema v5; renamed from filter_active). */
  auto_classify_active: number;
  /** Cached embedding vector (schema v5) — Float32Array bytes, NULL = not yet computed. */
  embedding: Buffer | null;
  /** The embedding source `embedding` was computed with — `"local:<modelId>"`/`"api:<modelId>"`; a mismatch (model OR provider switched in Settings) invalidates it. */
  embedding_model: string | null;
  /** How many vectors are folded into `embedding` (the seed always counts as 1) — schema v6. Denominator for the running-mean fold. */
  embedding_count: number;
  created_at: number;
  updated_at: number;
}

export function rowToCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    collapsed: row.collapsed === 1,
    autoClassifyActive: row.auto_classify_active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createSession(session: Omit<Session, 'createdAt' | 'updatedAt' | 'categoryId'>): Session {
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
  // (`setSessionCategory`), so the column is not part of the input.
  return { ...session, categoryId: null, createdAt: now, updatedAt: now };
}

export function deleteSession(id: string): void {
  const db = getDb();
  // Explicit BEGIN/COMMIT rather than db.transaction(): the two deletes must
  // be atomic together (the FTS shadow table has no FK to sessions), and
  // the shimmed node:sqlite test handle has no .transaction() method.
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM messages_fts WHERE session_id = ?').run(id);
    // Cascades (schema v2) remove messages and their attachments in one statement.
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');
}

export function renameSession(id: string, name: string): void {
  const db = getDb();
  const stmt = db.prepare('UPDATE sessions SET name = ?, updated_at = ? WHERE id = ?');
  stmt.run(name, Date.now(), id);
}

export function getSession(id: string): Session | null {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM sessions WHERE id = ?');
  const row = stmt.get(id) as SessionRow | undefined;
  return row ? rowToSession(row) : null;
}

export function getAllSessions(): Session[] {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM sessions ORDER BY sort_order ASC, id ASC');
  return (stmt.all() as SessionRow[]).map(rowToSession);
}

export interface ForkSessionParams {
  sourceSessionId: string;
  anchorMessageId: string;
  mode: 'prefix' | 'suffix';
  /** Generated by the caller (the IPC handler), like session:create does. */
  newSessionId: string;
  newName: string;
}

/**
 * Copies a range of one session's messages (and their attachments) into a
 * brand-new session — the shared primitive behind "Fork" (prefix: start..
 * anchor, inclusive) and "Split" (suffix: anchor..end, inclusive).
 *
 * Deliberately does NOT call `addMessage()`/`addAttachment()`: those hardcode
 * `created_at: Date.now()` (or, for attachments, only write 6 of the 8
 * columns) — a fork must preserve the ORIGINAL timestamps/model/tool_calls
 * and every attachment column, or the copy silently loses data. The
 * structural `INSERT ... SELECT ... WHERE id = ?` form below copies whatever
 * the source row actually holds, so it can't drift from `addMessage`'s
 * column list the way a hand-typed re-insert could.
 */
export function forkSession(params: ForkSessionParams): Session {
  const db = getDb();
  const source = getSession(params.sourceSessionId);
  if (!source) throw new Error(`forkSession: source session '${params.sourceSessionId}' not found`);

  const anchorRow = db
    .prepare('SELECT rowid AS rid FROM messages WHERE id = ? AND session_id = ?')
    .get(params.anchorMessageId, params.sourceSessionId) as { rid: number } | undefined;
  if (!anchorRow) {
    throw new Error(`forkSession: anchor message '${params.anchorMessageId}' not in session '${params.sourceSessionId}'`);
  }

  // Explicit BEGIN/COMMIT, same reason as deleteSession/reorderSessions: the
  // node:sqlite test shim has no .transaction() method.
  db.exec('BEGIN');
  try {
    // createSession() issues no transaction of its own, so it enlists in
    // this one and its sort_order/categoryId behavior applies verbatim.
    const newSession = createSession({
      id: params.newSessionId,
      name: params.newName,
      model: source.model,
      systemPrompt: source.systemPrompt,
    });

    const rangeOp = params.mode === 'prefix' ? '<=' : '>=';
    const rows = db
      .prepare(`SELECT id, role FROM messages WHERE session_id = ? AND rowid ${rangeOp} ? ORDER BY rowid ASC`)
      .all(params.sourceSessionId, anchorRow.rid) as Array<{ id: string; role: string }>;

    const insertMessage = db.prepare(`
      INSERT INTO messages (id, session_id, role, content, model, created_at, tool_calls)
      SELECT ?, ?, role, content, model, created_at, tool_calls FROM messages WHERE id = ?
    `);
    const insertFts = db.prepare(`
      INSERT INTO messages_fts (message_id, session_id, role, content)
      SELECT ?, ?, role, content FROM messages WHERE id = ? AND role != 'system'
    `);
    const selectAttachmentIds = db.prepare('SELECT id FROM attachments WHERE message_id = ?');
    const insertAttachment = db.prepare(`
      INSERT INTO attachments (id, message_id, filename, mime_type, data, size, extracted_text, extracted_by)
      SELECT ?, ?, filename, mime_type, data, size, extracted_text, extracted_by FROM attachments WHERE id = ?
    `);

    for (const { id: oldMessageId, role } of rows) {
      const newMessageId = crypto.randomUUID();
      insertMessage.run(newMessageId, newSession.id, oldMessageId);
      if (role !== 'system') {
        insertFts.run(newMessageId, newSession.id, oldMessageId);
      }
      const attachmentIds = selectAttachmentIds.all(oldMessageId) as Array<{ id: string }>;
      for (const { id: oldAttachmentId } of attachmentIds) {
        insertAttachment.run(crypto.randomUUID(), newMessageId, oldAttachmentId);
      }
    }

    db.exec('COMMIT');
    return newSession;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Rewrites `sort_order` over the provided ids (index = list position,
 * top-first). Only the provided ids are rewritten — omitted sessions (only
 * the hidden pending "New Chat" can be omitted; its negative sort_order
 * keeps it ahead of the 0..n-1 block) keep their stored value. Every
 * provided id must exist: the unknown-id check is a PRE-CHECK before
 * `BEGIN`, so on failure nothing is written and the order is simply
 * untouched (there is no rollback to speak of).
 */
export function reorderSessions(orderedIds: string[]): void {
  const db = getDb();
  const stored = (db.prepare('SELECT id FROM sessions').all() as Array<{ id: string }>).map((r) => r.id);
  const storedSet = new Set(stored);
  for (const id of orderedIds) {
    if (!storedSet.has(id)) throw new Error(`reorderSessions: unknown session id '${id}'`);
  }
  // Explicit BEGIN/COMMIT, same reason as deleteSession: the node:sqlite
  // test shim has no .transaction() method.
  db.exec('BEGIN');
  try {
    const stmt = db.prepare('UPDATE sessions SET sort_order = ? WHERE id = ?');
    orderedIds.forEach((id, index) => stmt.run(index, id));
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');
}

/**
 * Creates a category at the END of the user-defined order: `sort_order` is
 * the current maximum + 1, with an explicit NULL guard — `MAX()` of an empty
 * table is NULL and `NULL + 1 = NULL` would violate the NOT NULL column
 * (and a stored NULL would sort first under `ORDER BY sort_order ASC`).
 */
export function createCategory(name: string): Category {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new Error('createCategory: name must not be empty');
  const now = Date.now();
  const id = crypto.randomUUID();
  const db = getDb();
  const maxRow = db.prepare('SELECT MAX(sort_order) AS max_so FROM categories').get() as { max_so: number | null };
  const sortOrder = maxRow.max_so === null ? 0 : maxRow.max_so + 1;
  db.prepare('INSERT INTO categories (id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, trimmed, sortOrder, now, now);
  return {
    id,
    name: trimmed,
    description: '',
    collapsed: false,
    autoClassifyActive: false,
    createdAt: now,
    updatedAt: now,
  };
}

export function getAllCategories(): Category[] {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM categories ORDER BY sort_order ASC, id ASC');
  return (stmt.all() as CategoryRow[]).map(rowToCategory);
}

export function getCategory(id: string): Category | null {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM categories WHERE id = ?');
  const row = stmt.get(id) as CategoryRow | undefined;
  return row ? rowToCategory(row) : null;
}

/**
 * Renames a category and returns the refreshed row, or `null` for unknown
 * ids (so the IPC handler can surface a clean "not found" error). Sessions
 * are untouched — the FK references the id, not the name.
 */
export function renameCategory(id: string, name: string): Category | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new Error('renameCategory: name must not be empty');
  const db = getDb();
  // Name feeds the embedding text (see categoryEmbeddingText), so a rename must
  // invalidate any cached embedding the same way setCategoryContent does.
  db.prepare(
    'UPDATE categories SET name = ?, embedding = NULL, embedding_model = NULL, embedding_count = 0, updated_at = ? WHERE id = ?'
  ).run(trimmed, Date.now(), id);
  return getCategory(id);
}

/**
 * Deletes a category. The unknown-id check is a PRE-CHECK so a bad id
 * throws before anything is written.
 *
 * - `'with-sessions'`: one explicit transaction — per-session `messages_fts`
 *   rows (the FTS shadow table has no FK to sessions), then the sessions
 *   themselves (cascades messages/attachments), then the category.
 * - `'only'`: NO transaction — a single DELETE unassigns the category's
 *   sessions via the FK `ON DELETE SET NULL`. FK enforcement rides on
 *   `getDb()`'s connection-level `PRAGMA foreign_keys = ON`; the pragma is
 *   a no-op inside a transaction, so wrapping this in BEGIN/COMMIT with
 *   scoped pragma handling would silently leave SET NULL off.
 */
export function deleteCategory(id: string, mode: 'with-sessions' | 'only'): void {
  const db = getDb();
  const existing = db.prepare('SELECT id FROM categories WHERE id = ?').get(id);
  if (!existing) throw new Error(`deleteCategory: unknown category id '${id}'`);
  if (mode === 'with-sessions') {
    // Explicit BEGIN/COMMIT rather than db.transaction(): the node:sqlite
    // test shim has no .transaction() method (same reason as deleteSession).
    db.exec('BEGIN');
    try {
      const sessions = db.prepare('SELECT id FROM sessions WHERE category_id = ?').all(id) as Array<{ id: string }>;
      const ftsStmt = db.prepare('DELETE FROM messages_fts WHERE session_id = ?');
      const sessionStmt = db.prepare('DELETE FROM sessions WHERE id = ?');
      for (const { id: sessionId } of sessions) {
        ftsStmt.run(sessionId);
        sessionStmt.run(sessionId);
      }
      db.prepare('DELETE FROM categories WHERE id = ?').run(id);
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    db.exec('COMMIT');
  } else {
    db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  }
}

/**
 * Exact mirror of `reorderSessions` for the category order: rewrites
 * `sort_order = 0..n-1` (top-first) over the given ids, all in one
 * transaction. Unknown ids throw in the pre-check, before `BEGIN`.
 */
export function reorderCategories(orderedIds: string[]): void {
  const db = getDb();
  const stored = (db.prepare('SELECT id FROM categories').all() as Array<{ id: string }>).map((r) => r.id);
  const storedSet = new Set(stored);
  for (const id of orderedIds) {
    if (!storedSet.has(id)) throw new Error(`reorderCategories: unknown category id '${id}'`);
  }
  db.exec('BEGIN');
  try {
    const stmt = db.prepare('UPDATE categories SET sort_order = ? WHERE id = ?');
    orderedIds.forEach((id, index) => stmt.run(index, id));
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');
}

/**
 * Toggles a category's persisted collapse state. The unknown-id check is
 * a PRE-CHECK so a bad id throws before anything is written (same
 * contract as deleteCategory). Deliberately no `updated_at` bump —
 * collapse is a view setting, not category content.
 */
export function setCategoryCollapsed(id: string, collapsed: boolean): void {
  const db = getDb();
  const existing = db.prepare('SELECT id FROM categories WHERE id = ?').get(id);
  if (!existing) throw new Error(`setCategoryCollapsed: unknown category id '${id}'`);
  db.prepare('UPDATE categories SET collapsed = ? WHERE id = ?').run(collapsed ? 1 : 0, id);
}

/**
 * Replaces a category's name/description/auto-classify flag wholesale.
 * Unlike `setCategoryCollapsed` (a view setting), this DOES bump
 * `updated_at` — name/description/active are category content. Editing
 * later never retroactively touches existing session assignments: this
 * function only writes to `categories`.
 *
 * A name/description change invalidates the cached embedding (nulled here,
 * not recomputed inline) — this stays instant/offline-capable; the next
 * classification that consults this category lazily recomputes it (see
 * `getCategoriesNeedingEmbedding`).
 *
 * Activating auto-classify (`active: true`) is rejected once
 * `MAX_ACTIVE_CLASSIFY_CATEGORIES` other categories already have it active —
 * bounds how many cached vectors one classification ever compares against.
 * The GUI mirrors this cap so the common case never reaches it.
 */
export function setCategoryContent(id: string, content: CategoryContentInput): Category | null {
  const db = getDb();
  const existing = getCategory(id);
  if (!existing) throw new Error(`setCategoryContent: unknown category id '${id}'`);
  if (content.active) {
    const activeCount = (
      db.prepare('SELECT COUNT(*) AS n FROM categories WHERE auto_classify_active = 1 AND id != ?').get(id) as {
        n: number;
      }
    ).n;
    if (activeCount >= MAX_ACTIVE_CLASSIFY_CATEGORIES) {
      throw new Error(`setCategoryContent: maximum of ${MAX_ACTIVE_CLASSIFY_CATEGORIES} auto-classify categories already reached`);
    }
  }
  const name = content.name.trim();
  const description = content.description.trim();
  const contentChanged = name !== existing.name || description !== existing.description;
  if (contentChanged) {
    db.prepare(
      'UPDATE categories SET name = ?, description = ?, auto_classify_active = ?, embedding = NULL, embedding_model = NULL, embedding_count = 0, updated_at = ? WHERE id = ?',
    ).run(name, description, content.active ? 1 : 0, Date.now(), id);
  } else {
    db.prepare('UPDATE categories SET auto_classify_active = ?, updated_at = ? WHERE id = ?').run(
      content.active ? 1 : 0,
      Date.now(),
      id,
    );
  }
  return getCategory(id);
}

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
 * - `'end'`: the manual/menu "Move to category" path — appended after
 *   everything else, matching how it has always behaved.
 * - `'start'`: the embedding auto-classification path (`commitAutoClassification`,
 *   `commitAutoClassifications`) — placed first, the same MIN - 1
 *   convention `createSession` already uses for a brand-new session, so a
 *   session the user is newly seeing land in this category surfaces at the
 *   top rather than getting buried under existing ones.
 */
export function setSessionCategory(
  sessionId: string,
  categoryId: string | null,
  position: 'start' | 'end' = 'end',
): Session {
  const db = getDb();
  const sessionRow = db.prepare('SELECT id FROM sessions WHERE id = ?').get(sessionId);
  if (!sessionRow) throw new Error(`setSessionCategory: unknown session id '${sessionId}'`);
  if (categoryId !== null) {
    const catRow = db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId);
    if (!catRow) throw new Error(`setSessionCategory: unknown category id '${categoryId}'`);
  }
  const orderRow =
    position === 'start'
      ? (db.prepare('SELECT COALESCE(MIN(sort_order), 1) - 1 AS so FROM sessions').get() as { so: number })
      : (db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS so FROM sessions').get() as { so: number });
  db.prepare('UPDATE sessions SET category_id = ?, sort_order = ? WHERE id = ?').run(categoryId, orderRow.so, sessionId);
  const refreshed = getSession(sessionId);
  if (!refreshed) throw new Error(`setSessionCategory: session '${sessionId}' vanished before refresh`);
  return refreshed;
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}
