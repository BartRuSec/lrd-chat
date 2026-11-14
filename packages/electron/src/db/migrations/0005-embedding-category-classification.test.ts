import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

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

/** Same `better-sqlite3` → `node:sqlite` shim as `db.test.ts` / `0004-*.test.ts`. */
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
const db = await import('../db.js');
const categories = await import('../../categories/categories.js');

let tmpDir: string;
let dbFile: string;

/** v4-shape `categories` table — the keyword-filter columns this migration replaces. */
const OLD_SCHEMA_SQL = `
  CREATE TABLE categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    collapsed INTEGER NOT NULL DEFAULT 0,
    filter_phrases TEXT NOT NULL DEFAULT '[]',
    filter_match_mode TEXT NOT NULL DEFAULT 'any',
    filter_active INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER,
    updated_at INTEGER
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    model TEXT NOT NULL,
    system_prompt TEXT,
    category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    sort_order INTEGER,
    created_at INTEGER,
    updated_at INTEGER
  );
`;

const seedOldDb = (rows: Array<Record<string, unknown>>): void => {
  const raw = new Database(dbFile);
  raw.exec(OLD_SCHEMA_SQL);
  const stmt = raw.prepare(`
    INSERT INTO categories (id, name, sort_order, collapsed, filter_phrases, filter_match_mode, filter_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of rows) {
    stmt.run(
      r.id,
      r.name,
      r.sort_order ?? 0,
      r.collapsed ?? 0,
      r.filter_phrases ?? '[]',
      r.filter_match_mode ?? 'any',
      r.filter_active ?? 0,
      r.created_at ?? 1,
      r.updated_at ?? 1,
    );
  }
  raw.pragma('user_version = 4');
  raw.close();
};

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-migration-0005-test-'));
  dbFile = path.join(tmpDir, 'test.db');
});

afterEach(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('migration0005 (categories embedding classification)', () => {
  it('adds description/embedding/embedding_model, drops the old filter columns, and renames filter_active', () => {
    seedOldDb([{ id: 'c1', name: 'Work', sort_order: 0, filter_phrases: '[]', filter_active: 1, created_at: 1, updated_at: 1 }]);
    db.setDbPathForTests(dbFile);

    const loaded = categories.getAllCategories(); // triggers the lazy getDb() → initSchema() → migration run

    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({ id: 'c1', name: 'Work', description: '', autoClassifyActive: true });

    const cols = (db.getDb().prepare('PRAGMA table_info(categories)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).not.toContain('filter_phrases');
    expect(cols).not.toContain('filter_match_mode');
    expect(cols).not.toContain('filter_active');
    expect(cols).toContain('auto_classify_active');
    expect(cols).toContain('embedding');
    expect(cols).toContain('embedding_model');
  });

  it('seeds description from non-empty filter_phrases (comma-joined), preserving prior user effort', () => {
    seedOldDb([
      { id: 'c1', name: 'React', sort_order: 0, filter_phrases: JSON.stringify(['React', 'JSX']), filter_active: 1, created_at: 1, updated_at: 1 },
    ]);
    db.setDbPathForTests(dbFile);

    expect(categories.getCategory('c1')?.description).toBe('React, JSX');
  });

  it('leaves description empty when filter_phrases was empty', () => {
    seedOldDb([{ id: 'c1', name: 'Empty', sort_order: 0, filter_phrases: '[]', filter_active: 0, created_at: 1, updated_at: 1 }]);
    db.setDbPathForTests(dbFile);

    expect(categories.getCategory('c1')?.description).toBe('');
  });

  it('leaves pre-existing name/collapsed/sort_order untouched', () => {
    seedOldDb([{ id: 'c1', name: 'Work', sort_order: 2, collapsed: 1, created_at: 1, updated_at: 1 }]);
    db.setDbPathForTests(dbFile);

    const loaded = categories.getCategory('c1');

    expect(loaded).toMatchObject({ id: 'c1', name: 'Work', collapsed: true });
  });
});
