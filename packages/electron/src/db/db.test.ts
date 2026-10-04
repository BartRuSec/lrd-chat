import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MAX_ACTIVE_CLASSIFY_CATEGORIES } from '@lrdchat/constants';

interface ShimStatement {
  run: (...params: unknown[]) => unknown;
  get: (...params: unknown[]) => unknown;
  all: (...params: unknown[]) => unknown[];
}

interface ShimDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => ShimStatement;
  close: () => void;
}

/**
 * `better-sqlite3` is a native module rebuilt for the ELECTRON ABI by the
 * root `postinstall` (electron-builder install-app-deps), so it cannot be
 * loaded under plain Node in unit tests. We shim it with Node's built-in
 * `node:sqlite` (same SQL dialect, file-backed) so the REAL schema DDL,
 * migrations and CRUD logic run for real.
 */
const { DatabaseSync } = vi.hoisted(() => {
  const sqliteModule = process.getBuiltinModule('node:sqlite') as unknown as {
    DatabaseSync: new (filename: string) => ShimDatabase;
  };
  return sqliteModule;
});

vi.mock('better-sqlite3', () => {
  class BetterSqlite3Shim {
    private inner: ShimDatabase;

    constructor(filename: string) {
      this.inner = new DatabaseSync(filename);
    }

    pragma(source: string, options?: { simple?: boolean }): unknown {
      if (options?.simple) {
        const row = this.inner.prepare(`PRAGMA ${source}`).get() as Record<string, unknown>;
        return Object.values(row)[0];
      }
      this.inner.exec(`PRAGMA ${source};`);
      return undefined;
    }

    exec(sql: string): void {
      this.inner.exec(sql);
    }

    prepare(sql: string): ShimStatement {
      const stmt = this.inner.prepare(sql);
      return {
        run: (...params: unknown[]) => stmt.run(...params),
        get: (...params: unknown[]) => stmt.get(...params),
        all: (...params: unknown[]) => stmt.all(...params),
      };
    }

    close(): void {
      this.inner.close();
    }
  }
  return { default: BetterSqlite3Shim };
});

vi.mock('electron', () => ({ app: { getPath: vi.fn(() => '/mock/userData') } }));

const { default: Database } = await import('better-sqlite3');
import * as db from './db.js';
import * as sessions from '../sessions/sessions.js';
import { setSessionCategoryRow } from '../sessions/sessions.data.js';
import * as messages from '../messages/messages.data.js';
import * as centroid from '../classification/categoryCentroid.js';
import { runMigrations } from './migrate.js';
import type { Migration } from './migrations/types.js';
import { MIGRATIONS } from './migrations/index.js';
import { BASE_VERSION } from './schema/baseSchema.js';

let tmpDir: string;
let dbFile: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-db-test-'));
  dbFile = path.join(tmpDir, 'test.db');
  db.setDbPathForTests(dbFile);
});

afterEach(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const tableNames = (d: InstanceType<typeof Database>): string[] =>
  (d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>)
    .map((row) => row.name)
    .sort();

const userVersion = (d: InstanceType<typeof Database>): number =>
  d.pragma('user_version', { simple: true }) as number;

describe('initSchema — fresh install', () => {
  it('creates the current base schema including mcp_servers, the extraction cache, messages_fts and categories', () => {
    const file = path.join(tmpDir, 'fresh.db');
    const d = new Database(file);
    db.initSchema(d);
    expect(userVersion(d)).toBe(BASE_VERSION);
    expect(tableNames(d)).toContain('mcp_servers');
    // The FTS5 shadow table is a virtual table, but it still appears in
    // sqlite_master with type = 'table' — the existing helper sees it.
    expect(tableNames(d)).toContain('messages_fts');
    const sessionCols = (d.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map((r) => r.name);
    expect(sessionCols).toContain('sort_order');
    const cols = (d.prepare('PRAGMA table_info(mcp_servers)').all() as Array<{ name: string }>).map((r) => r.name);
    expect(cols).toContain('config_json');
    expect(cols).toContain('enabled');
    d.close();
  });

  it('is a no-op when the schema is already at the current version', () => {
    const file = path.join(tmpDir, 'fresh2.db');
    const d = new Database(file);
    db.initSchema(d);
    db.initSchema(d); // second run must early-return without error
    expect(userVersion(d)).toBe(BASE_VERSION);
    d.close();
  });

  it('the base schema already includes messages.tool_calls — fresh installs never replay migration0002', () => {
    const file = path.join(tmpDir, 'fresh-toolcalls.db');
    const d = new Database(file);
    db.initSchema(d);
    const cols = (d.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('tool_calls');
    d.close();
  });
});

describe('runMigrations — generic mechanism', () => {
  const fakeMigration: Migration = {
    version: BASE_VERSION + 1,
    description: 'test-only: add a marker column',
    up(d) {
      d.exec('ALTER TABLE sessions ADD COLUMN marker TEXT;');
    },
  };

  it('applies a pending migration on top of an already-initialized base schema', () => {
    const file = path.join(tmpDir, 'migrate-pending.db');
    const d = new Database(file);
    db.initSchema(d);
    expect(userVersion(d)).toBe(BASE_VERSION);

    runMigrations(d, [fakeMigration], BASE_VERSION);

    expect(userVersion(d)).toBe(BASE_VERSION + 1);
    const cols = (d.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('marker');
    d.close();
  });

  it('fresh install (version 0) runs the base schema and any pending migrations in one pass', () => {
    const file = path.join(tmpDir, 'migrate-fresh.db');
    const d = new Database(file);

    runMigrations(d, [fakeMigration], BASE_VERSION);

    expect(userVersion(d)).toBe(BASE_VERSION + 1);
    expect(tableNames(d)).toContain('mcp_servers'); // the base schema landed too
    const cols = (d.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('marker');
    d.close();
  });

  it('is a no-op once already at the highest known version', () => {
    const file = path.join(tmpDir, 'migrate-noop.db');
    const d = new Database(file);
    runMigrations(d, [fakeMigration], BASE_VERSION);
    expect(userVersion(d)).toBe(BASE_VERSION + 1);

    runMigrations(d, [fakeMigration], BASE_VERSION); // nothing left to apply

    expect(userVersion(d)).toBe(BASE_VERSION + 1);
    d.close();
  });

  it('throws on an unsupported future version', () => {
    const file = path.join(tmpDir, 'migrate-future.db');
    const d = new Database(file);
    d.pragma('user_version = 99');
    expect(() => runMigrations(d, [fakeMigration], BASE_VERSION)).toThrow(
      'Unsupported database schema version: 99',
    );
    d.close();
  });
});

describe('MIGRATIONS registry — invariants', () => {
  // 2, not BASE_VERSION + 1: BASE_VERSION is squashed forward to track the
  // newest migration (see the next test), so it can no longer anchor this
  // check. The product's real migration history started at v1 (the original,
  // now-historical base) and the first migration is v2 — that anchor is
  // fixed forever, independent of how far BASE_VERSION has since caught up.
  const FIRST_MIGRATION_VERSION = 2;

  it('is strictly ascending and contiguous, starting at 2', () => {
    let expected = FIRST_MIGRATION_VERSION;
    for (const migration of MIGRATIONS) {
      expect(migration.version).toBe(expected);
      expected += 1;
    }
  });

  it('BASE_VERSION is squashed forward to match the newest migration — fresh installs must never replay migration history', () => {
    const newest =
      MIGRATIONS.length > 0 ? MIGRATIONS[MIGRATIONS.length - 1].version : FIRST_MIGRATION_VERSION - 1;
    expect(BASE_VERSION).toBe(newest);
  });
});

describe('categories', () => {
  // ── schema lines — RAW handle (DDL shape only; no FK/CRUD assertions) ───

  it('fresh install: base version, categories table (+ collapsed column) + sessions.category_id column', () => {
    const file = path.join(tmpDir, 'fresh-cat.db');
    const d = new Database(file);
    db.initSchema(d);

    expect(userVersion(d)).toBe(BASE_VERSION);
    expect(tableNames(d)).toContain('categories');
    const sessionCols = (d.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>)
      .map((c) => c.name);
    expect(sessionCols).toContain('category_id');
    d.close();
  });

  // ── CRUD lines — module db.* (getDb() has foreign_keys = ON) ─────────

  it('createCategory appends at the end — first category lands at sort_order 0 (MAX → NULL guard)', () => {
    const a = db.createCategory('Alpha');
    const b = db.createCategory('Beta');
    const c = db.createCategory('Gamma');
    // v12: new categories are born expanded.
    expect(a.collapsed).toBe(false);
    expect(b.collapsed).toBe(false);
    expect(c.collapsed).toBe(false);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM categories')
      .all() as Array<{ id: string; sort_order: number }>;
    const byId = new Map(raw.map((r) => [r.id, r.sort_order]));
    expect(byId.get(a.id)).toBe(0);
    expect(byId.get(b.id)).toBe(1);
    expect(byId.get(c.id)).toBe(2);
    // getAllCategories returns sort_order ASC, id ASC
    expect(db.getAllCategories().map((x) => x.id)).toEqual([a.id, b.id, c.id]);
  });

  it('createCategory rejects empty / whitespace-only names (nothing written)', () => {
    expect(() => db.createCategory('')).toThrow('createCategory: name must not be empty');
    expect(() => db.createCategory('   ')).toThrow('createCategory: name must not be empty');
    expect(db.getAllCategories()).toHaveLength(0);
  });

  it('createCategory allows duplicate names (distinct ids)', () => {
    const a = db.createCategory('Work');
    const b = db.createCategory('Work');
    expect(a.id).not.toBe(b.id);
    expect(db.getAllCategories().map((x) => x.name)).toEqual(['Work', 'Work']);
  });

  it('renameCategory updates name + updated_at; returns null for unknown id', () => {
    const a = db.createCategory('Alpha');
    const before = Date.now();
    const updated = db.renameCategory(a.id, 'Alpha 2');
    expect(updated).toEqual(expect.objectContaining({ id: a.id, name: 'Alpha 2' }));
    expect(updated?.updatedAt).toBeGreaterThanOrEqual(before);
    expect(db.renameCategory('ghost', 'X')).toBeNull();
  });

  it('renameCategory rejects empty / whitespace-only names (row untouched)', () => {
    const a = db.createCategory('Alpha');
    expect(() => db.renameCategory(a.id, '  ')).toThrow('renameCategory: name must not be empty');
    expect(db.getCategory(a.id)?.name).toBe('Alpha');
  });

  it('renameCategory nulls out the cached embedding — the Sidebar renames via this path, not setCategoryContent', () => {
    const a = db.createCategory('Maile');
    db.setCategoryContent(a.id, { name: a.name, description: '', active: true });
    centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0, 0]), [], 'm1');
    expect(centroid.getCategoriesNeedingEmbedding('m1')).toHaveLength(0);

    db.renameCategory(a.id, 'Faktury');

    expect(centroid.getCategoriesNeedingEmbedding('m1').map((c) => c.id)).toEqual([a.id]);
  });

  it('reorderCategories rewrites positions 0..n-1 over the provided ids (top-first)', () => {
    const a = db.createCategory('A');
    const b = db.createCategory('B');
    const c = db.createCategory('C');
    db.reorderCategories([c.id, a.id, b.id]);
    expect(db.getAllCategories().map((x) => x.id)).toEqual([c.id, a.id, b.id]);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM categories')
      .all() as Array<{ id: string; sort_order: number }>;
    const byId = new Map(raw.map((r) => [r.id, r.sort_order]));
    expect(byId.get(c.id)).toBe(0);
    expect(byId.get(a.id)).toBe(1);
    expect(byId.get(b.id)).toBe(2);
  });

  it('reorderCategories with an unknown id throws in the pre-check, leaving the order untouched', () => {
    const a = db.createCategory('A');
    const b = db.createCategory('B');
    expect(() => db.reorderCategories([b.id, 'ghost', a.id])).toThrow(
      "reorderCategories: unknown category id 'ghost'",
    );
    expect(db.getAllCategories().map((x) => x.id)).toEqual([a.id, b.id]);
  });

  it('setSessionCategory assigns a valid category; getAllSessions reflects it', () => {
    const s = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    const updated = setSessionCategoryRow(s.id, cat.id);
    expect(updated.categoryId).toBe(cat.id);
    expect(sessions.getAllSessions().find((x) => x.id === s.id)?.categoryId).toBe(cat.id);
  });

  it('setSessionCategory with null unassigns (back to top level)', () => {
    const s = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    setSessionCategoryRow(s.id, cat.id);
    const updated = setSessionCategoryRow(s.id, null);
    expect(updated.categoryId).toBeNull();
    expect(sessions.getSession(s.id)?.categoryId).toBeNull();
  });

  it('setSessionCategory unknown session id throws; unknown category id throws (row untouched)', () => {
    const s = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    expect(() => setSessionCategoryRow('ghost', cat.id)).toThrow(
      "setSessionCategoryRow: unknown session id 'ghost'",
    );
    expect(() => setSessionCategoryRow(s.id, 'ghost')).toThrow(
      "setSessionCategoryRow: unknown category id 'ghost'",
    );
    expect(sessions.getSession(s.id)?.categoryId).toBeNull();
  });

  it('setSessionCategory does not bump updated_at (assignment is not activity)', () => {
    const s = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const pre = sessions.getSession(s.id)?.updatedAt;
    const cat = db.createCategory('Work');
    const updated = setSessionCategoryRow(s.id, cat.id);
    expect(updated.updatedAt).toBe(pre);
    expect(sessions.getSession(s.id)?.updatedAt).toBe(pre);
  });

  it('setSessionCategory appends at the END of the destination list (sort_order = MAX + 1)', () => {
    // Two sessions already in the category (sort_order 0, 1 in the flat
    // list); the mover must land AFTER both.
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const mover = sessions.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    setSessionCategoryRow(s1.id, cat.id);
    setSessionCategoryRow(s2.id, cat.id);

    const updated = setSessionCategoryRow(mover.id, cat.id);

    expect(updated.categoryId).toBe(cat.id);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions WHERE category_id = ? ORDER BY sort_order ASC')
      .all(cat.id) as Array<{ id: string; sort_order: number }>;
    // Reads back LAST inside the category, with sort_order = list MAX + 1.
    expect(raw.map((r) => r.id)).toEqual([s1.id, s2.id, mover.id]);
    expect(raw[2].sort_order).toBe(Math.max(raw[0].sort_order, raw[1].sort_order) + 1);
  });

  it("setSessionCategory(..., 'start') places the session FIRST in the destination list (sort_order = MIN - 1)", () => {
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const mover = sessions.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    setSessionCategoryRow(s1.id, cat.id, 'start');
    setSessionCategoryRow(s2.id, cat.id, 'start');

    const updated = setSessionCategoryRow(mover.id, cat.id, 'start');

    expect(updated.categoryId).toBe(cat.id);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions WHERE category_id = ? ORDER BY sort_order ASC')
      .all(cat.id) as Array<{ id: string; sort_order: number }>;
    // Each 'start' placement lands ahead of everything before it.
    expect(raw.map((r) => r.id)).toEqual([mover.id, s2.id, s1.id]);
    expect(raw[0].sort_order).toBe(Math.min(raw[1].sort_order, raw[2].sort_order) - 1);
  });

  it("setSessionCategory(..., 'start') outranks every OTHER list too — the global minimum, not just within the category", () => {
    // A top-level session already sits at sort_order 0 (createSession's own
    // MIN - 1 convention). A 'start' category placement must still end up
    // ahead of it globally, or the destination category's own top-level
    // block could, in principle, collide/interleave incorrectly.
    const topLevel = sessions.createSession({ id: 'top', name: 'Top', model: 'gpt-4', systemPrompt: '' });
    const mover = sessions.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');

    setSessionCategoryRow(mover.id, cat.id, 'start');

    const raw = db.getDb().prepare('SELECT id, sort_order FROM sessions').all() as Array<{
      id: string;
      sort_order: number;
    }>;
    const byId = new Map(raw.map((r) => [r.id, r.sort_order]));
    expect(byId.get('mover')).toBeLessThan(byId.get('top') as number);
  });

  it('setSessionCategory to null appends at the end of the top-level subsequence', () => {
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const mover = sessions.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    setSessionCategoryRow(mover.id, cat.id);
    setSessionCategoryRow(s1.id, cat.id);

    setSessionCategoryRow(mover.id, null);

    // Top level now holds only s2 (s1 moved into the category) — the mover
    // appends AFTER it.
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions WHERE category_id IS NULL ORDER BY sort_order ASC')
      .all() as Array<{ id: string; sort_order: number }>;
    expect(raw.map((r) => r.id)).toEqual([s2.id, mover.id]);
  });

  it('setSessionCategory into an EMPTY category still uses the GLOBAL max (not scoped to that category)', () => {
    // Regression test: `sort_order` is one flat counter across ALL sessions
    // (same convention as createSession/reorderSessions/getAllSessions), so
    // an empty destination category must NOT reset the counter to 0 — that
    // would collide with whatever unrelated session already holds
    // sort_order 0 elsewhere. mover is the only session, so it already
    // holds sort_order 0 (see createSession); moving it must land at the
    // global MAX + 1, i.e. 1.
    const mover = sessions.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Empty');

    const updated = setSessionCategoryRow(mover.id, cat.id);

    expect(updated.categoryId).toBe(cat.id);
    const raw = db
      .getDb()
      .prepare('SELECT sort_order FROM sessions WHERE id = ?')
      .get(mover.id) as { sort_order: number };
    expect(raw.sort_order).toBe(1);
  });

  it('setSessionCategory into a brand-new EMPTY category never collides with a session in another category', () => {
    // The bug this guards against: moving a session into a freshly created,
    // empty category used to compute sort_order scoped to THAT category
    // (MAX of an empty set = 0), which could equal a sort_order already
    // used by a completely unrelated session sitting in a different
    // category — ambiguous/unstable sidebar ordering. Global MAX + 1 can
    // never collide with any existing row.
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const catA = db.createCategory('A');
    setSessionCategoryRow(s1.id, catA.id);
    setSessionCategoryRow(s2.id, catA.id);

    const catB = db.createCategory('B');
    setSessionCategoryRow(s2.id, catB.id);

    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions')
      .all() as Array<{ id: string; sort_order: number }>;
    const sortOrders = raw.map((r) => r.sort_order);
    expect(new Set(sortOrders).size).toBe(sortOrders.length);
  });

  it('setCategoryCollapsed toggles the persisted flag (true then false)', () => {
    const a = db.createCategory('Work');
    expect(db.getCategory(a.id)?.collapsed).toBe(false);

    db.setCategoryCollapsed(a.id, true);
    expect(db.getCategory(a.id)?.collapsed).toBe(true);

    db.setCategoryCollapsed(a.id, false);
    expect(db.getCategory(a.id)?.collapsed).toBe(false);
    // getAllCategories reflects it too.
    expect(db.getAllCategories().find((x) => x.id === a.id)?.collapsed).toBe(false);
  });

  it('setCategoryCollapsed with an unknown id throws and writes nothing', () => {
    const a = db.createCategory('Work');
    expect(() => db.setCategoryCollapsed('ghost', true)).toThrow(
      "setCategoryCollapsed: unknown category id 'ghost'",
    );
    expect(db.getAllCategories().map((x) => x.id)).toEqual([a.id]);
    expect(db.getCategory(a.id)?.collapsed).toBe(false);
  });

  it("deleteCategory('only') keeps the category's sessions (FK ON DELETE SET NULL)", () => {
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const s3 = sessions.createSession({ id: 's3', name: 'S3', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    const other = db.createCategory('Other');
    setSessionCategoryRow(s1.id, cat.id);
    setSessionCategoryRow(s2.id, cat.id);
    setSessionCategoryRow(s3.id, other.id);

    db.deleteCategory(cat.id, 'only');

    expect(db.getCategory(cat.id)).toBeNull();
    const all = sessions.getAllSessions();
    expect(all).toHaveLength(3);
    expect(all.find((x) => x.id === s1.id)?.categoryId).toBeNull();
    expect(all.find((x) => x.id === s2.id)?.categoryId).toBeNull();
    expect(all.find((x) => x.id === s3.id)?.categoryId).toBe(other.id);
  });

  it("deleteCategory('with-sessions') removes the sessions, their messages and FTS rows; others untouched", () => {
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const top = sessions.createSession({ id: 'top', name: 'Top', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    setSessionCategoryRow(s1.id, cat.id);
    setSessionCategoryRow(s2.id, cat.id);
    messages.addMessage({ id: 'm1', sessionId: s1.id, role: 'user', content: 'hello work' });
    messages.addMessage({ id: 'm2', sessionId: s2.id, role: 'assistant', content: 'hi there' });
    messages.addMessage({ id: 'm3', sessionId: top.id, role: 'user', content: 'stay safe' });

    db.deleteCategory(cat.id, 'with-sessions');

    expect(db.getCategory(cat.id)).toBeNull();
    expect(sessions.getAllSessions().map((x) => x.id)).toEqual(['top']);
    // FTS rows for the deleted sessions are gone; the survivor is still searchable.
    expect(messages.searchSessionsByContent('hello work')).toHaveLength(0);
    expect(messages.searchSessionsByContent('stay safe')).toHaveLength(1);
  });

  it('deleteCategory unknown id throws, nothing deleted', () => {
    const cat = db.createCategory('Work');
    expect(() => db.deleteCategory('ghost', 'only')).toThrow("deleteCategory: unknown category id 'ghost'");
    expect(() => db.deleteCategory('ghost', 'with-sessions')).toThrow(
      "deleteCategory: unknown category id 'ghost'",
    );
    expect(db.getCategory(cat.id)).not.toBeNull();
  });
});

describe('setCategoryContent', () => {
  it('persists and round-trips name/description/active, bumping updated_at', () => {
    const a = db.createCategory('Work');
    const before = Date.now();
    const updated = db.setCategoryContent(a.id, { name: 'Work 2', description: 'client emails', active: true });
    expect(updated).toMatchObject({ name: 'Work 2', description: 'client emails', autoClassifyActive: true });
    expect(updated?.updatedAt).toBeGreaterThanOrEqual(before);
    expect(db.getCategory(a.id)).toMatchObject({ name: 'Work 2', description: 'client emails', autoClassifyActive: true });
  });

  it('trims name and description', () => {
    const a = db.createCategory('Work');
    const updated = db.setCategoryContent(a.id, { name: '  Work  ', description: '  client emails  ', active: false });
    expect(updated).toMatchObject({ name: 'Work', description: 'client emails' });
  });

  it('unknown category id throws', () => {
    expect(() => db.setCategoryContent('ghost', { name: 'X', description: '', active: false })).toThrow(
      "setCategoryContent: unknown category id 'ghost'",
    );
  });

  it('a name/description change nulls out the cached embedding — lazily recomputed later', () => {
    const a = db.createCategory('Work');
    centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0, 0]), [], 'm1');
    db.setCategoryContent(a.id, { name: 'Work', description: '', active: true }); // active flips, but name/description are unchanged

    // Unchanged content: the cached embedding survives.
    expect(centroid.getCategoriesNeedingEmbedding('m1')).toHaveLength(0);

    db.setCategoryContent(a.id, { name: 'Work', description: 'now with a description', active: true });

    // Content changed: the embedding is invalidated, so the category is
    // reported as needing a fresh one again.
    expect(centroid.getCategoriesNeedingEmbedding('m1').map((c) => c.id)).toEqual([a.id]);
  });

  it('rejects activating past MAX_ACTIVE_CLASSIFY_CATEGORIES, leaving the row untouched', () => {
    for (let i = 0; i < MAX_ACTIVE_CLASSIFY_CATEGORIES; i++) {
      const c = db.createCategory(`Cat ${i}`);
      db.setCategoryContent(c.id, { name: c.name, description: '', active: true });
    }
    const extra = db.createCategory('One too many');
    expect(() => db.setCategoryContent(extra.id, { name: extra.name, description: '', active: true })).toThrow(
      `setCategoryContent: maximum of ${MAX_ACTIVE_CLASSIFY_CATEGORIES} auto-classify categories already reached`,
    );
    expect(db.getCategory(extra.id)?.autoClassifyActive).toBe(false);
  });

  it('re-saving an already-active category does not count itself against the cap', () => {
    for (let i = 0; i < MAX_ACTIVE_CLASSIFY_CATEGORIES; i++) {
      const c = db.createCategory(`Cat ${i}`);
      db.setCategoryContent(c.id, { name: c.name, description: '', active: true });
    }
    const all = db.getAllCategories();
    // Re-activating (e.g. editing the description) an already-active category
    // must not be blocked by its own row counting toward the cap.
    expect(() =>
      db.setCategoryContent(all[0].id, { name: all[0].name, description: 'updated', active: true }),
    ).not.toThrow();
  });
});

