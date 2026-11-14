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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-migration-0007-test-'));
  dbFile = path.join(tmpDir, 'test.db');
});

afterEach(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** The v6 base schema still carried `mcp_servers` — the current base SQL plus the table 0007 drops. */
const { BASE_SCHEMA_SQL } = await import('../schema/baseSchema.js');

const V6_MCP_SERVERS_SQL = `
  CREATE TABLE mcp_servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('stdio', 'http')),
    enabled INTEGER NOT NULL DEFAULT 1,
    config_json TEXT NOT NULL,
    created_at INTEGER,
    updated_at INTEGER
  );
`;

/** Seeds a v6 DB (v6 base schema + one mcp_servers row + one categories row) and stamps `user_version = 6`. */
const seedV6Db = (): void => {
  const raw = new Database(dbFile);
  // v6 predates `sessions.pinned` (0008) — strip it so the migration chain can add it.
  raw.exec(BASE_SCHEMA_SQL.replace('pinned INTEGER NOT NULL DEFAULT 0,', ''));
  raw.exec(V6_MCP_SERVERS_SQL);
  raw.prepare('INSERT INTO mcp_servers (id, name, type, enabled, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    's1',
    'Echo',
    'stdio',
    1,
    '{"type":"stdio","command":"node x.js"}',
    1,
    1,
  );
  raw.prepare('INSERT INTO categories (id, name, sort_order, collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    'c1',
    'Work',
    0,
    0,
    1,
    1,
  );
  raw.pragma('user_version = 6');
  raw.close();
};

const tableColumns = (table: string): string[] =>
  (db.getDb().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);

describe('migration0007 (drop mcp_servers)', () => {
  it('drops the mcp_servers table, leaving every other table and its data intact', () => {
    seedV6Db();
    db.setDbPathForTests(dbFile);

    expect(tableColumns('mcp_servers')).toEqual([]);
    expect(db.getDb().pragma('user_version', { simple: true })).toBe(8);

    expect(tableColumns('categories')).toContain('embedding_count');
    const category = db.getDb().prepare('SELECT name FROM categories WHERE id = ?').get('c1') as { name: string };
    expect(category.name).toBe('Work');
    expect(tableColumns('sessions')).toContain('category_id');
    expect(tableColumns('messages')).toContain('tool_calls');
  });

  it('a fresh install reaches the latest version straight from the base schema, without mcp_servers', () => {
    db.setDbPathForTests(dbFile);

    expect(tableColumns('mcp_servers')).toEqual([]);
    expect(db.getDb().pragma('user_version', { simple: true })).toBe(8);
    expect(tableColumns('categories')).toContain('id');
    expect(tableColumns('messages')).toContain('session_id');
  });
});
