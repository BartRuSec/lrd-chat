import Database from 'better-sqlite3';
import { app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import type { Category, CategoryContentInput } from '../types.js';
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

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}
