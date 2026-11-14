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

/** Same `better-sqlite3` → `node:sqlite` shim as `db.test.ts` / `0006-*.test.ts`. */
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

let tmpDir: string;
let dbFile: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-migration-0008-test-'));
  dbFile = path.join(tmpDir, 'test.db');
});

afterEach(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const { BASE_SCHEMA_SQL } = await import('../schema/baseSchema.js');

const tableColumns = (table: string): string[] =>
  (db.getDb().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);

describe('migration0008 (sessions.pinned)', () => {
  it('adds pinned = 0 to existing sessions', () => {
    const raw = new Database(dbFile);
    raw.exec(BASE_SCHEMA_SQL.replace('pinned INTEGER NOT NULL DEFAULT 0,', ''));
    raw.prepare('INSERT INTO sessions (id, name, model, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('s1', 'S', 'm', 0, 1, 1);
    raw.pragma('user_version = 7');
    raw.close();
    db.setDbPathForTests(dbFile);

    expect(db.getDb().pragma('user_version', { simple: true })).toBe(8);
    const row = db.getDb().prepare('SELECT pinned FROM sessions WHERE id = ?').get('s1') as { pinned: number };
    expect(row.pinned).toBe(0);
  });

  it('a fresh install has the column straight from the base schema', () => {
    db.setDbPathForTests(dbFile);
    expect(tableColumns('sessions')).toContain('pinned');
  });
});
