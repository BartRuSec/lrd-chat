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

/** Same `better-sqlite3` → `node:sqlite` shim as `db.test.ts` / `0003-*.test.ts`. */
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

/** Pre-v4 (v3-shape) `categories` table — no filter columns yet. */
const OLD_SCHEMA_SQL = `
  CREATE TABLE categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    collapsed INTEGER NOT NULL DEFAULT 0,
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
    INSERT INTO categories (id, name, sort_order, collapsed, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const r of rows) {
    stmt.run(r.id, r.name, r.sort_order ?? 0, r.collapsed ?? 0, r.created_at ?? 1, r.updated_at ?? 1);
  }
  raw.pragma('user_version = 3');
  raw.close();
};

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-migration-0004-test-'));
  dbFile = path.join(tmpDir, 'test.db');
});

afterEach(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('migration0004 (categories keyword filter)', () => {
  it('a pre-existing category row survives the full v3→latest migration chain (0004 then 0005) with sensible defaults', () => {
    // migration0004's own filter columns no longer survive to the current
    // schema — migration0005 replaces them (see
    // 0005-embedding-category-classification.test.ts for that step in
    // isolation). What's still meaningful to verify here is that a v3 row
    // upgrades cleanly all the way through both steps via the public API,
    // exactly as it does for every real user's existing database.
    seedOldDb([{ id: 'c1', name: 'Work', sort_order: 0, created_at: 1, updated_at: 1 }]);
    db.setDbPathForTests(dbFile);

    const loaded = categories.getAllCategories(); // triggers the lazy getDb() → initSchema() → migration run

    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({
      id: 'c1',
      name: 'Work',
      description: '',
      autoClassifyActive: false,
    });
  });

  it('leaves pre-existing name/collapsed/sort_order untouched', () => {
    seedOldDb([{ id: 'c1', name: 'Work', sort_order: 2, collapsed: 1, created_at: 1, updated_at: 1 }]);
    db.setDbPathForTests(dbFile);

    const loaded = categories.getCategory('c1');

    expect(loaded).toMatchObject({ id: 'c1', name: 'Work', collapsed: true });
  });
});
