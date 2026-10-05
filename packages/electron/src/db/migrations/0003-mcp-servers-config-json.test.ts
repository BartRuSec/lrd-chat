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

/**
 * Same `better-sqlite3` → `node:sqlite` shim as `db.test.ts` (native
 * better-sqlite3 needs the Electron ABI rebuild and cannot load under plain
 * Node/vitest) — duplicated here rather than shared, matching this repo's
 * existing convention of small test-setup duplication over a shared harness.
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
const { migration0003 } = await import('./0003-mcp-servers-config-json.js');

let tmpDir: string;
let dbFile: string;

const OLD_SCHEMA_SQL = `
  CREATE TABLE mcp_servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('stdio', 'http')),
    command TEXT,
    args TEXT,
    url TEXT,
    headers TEXT,
    env TEXT,
    api_key TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    allow_attachments INTEGER NOT NULL DEFAULT 1,
    max_tool_calls INTEGER NOT NULL DEFAULT 8,
    created_at INTEGER,
    updated_at INTEGER
  );
`;

/**
 * Writes a pre-migration (v2-shape) `mcp_servers` table, stamps
 * `user_version = 2`, then runs `migration0003.up()` directly on the raw
 * database and returns it open. The migration's contract is the v2→v3 row
 * conversion itself — since migration 0007 drops the table again (server
 * config moved to the settings store), the full migration chain can no
 * longer leave the converted rows observable, so this test verifies the
 * conversion in isolation rather than through the chain.
 */
const seedAndMigrate = (rows: Array<Record<string, unknown>>): InstanceType<typeof Database> => {
  const raw = new Database(dbFile);
  raw.exec(OLD_SCHEMA_SQL);
  const stmt = raw.prepare(`
    INSERT INTO mcp_servers (id, name, type, command, args, url, headers, enabled, created_at, updated_at, env, api_key, allow_attachments, max_tool_calls)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of rows) {
    stmt.run(
      r.id,
      r.name,
      r.type,
      r.command ?? null,
      r.args ?? null,
      r.url ?? null,
      r.headers ?? null,
      r.enabled ?? 1,
      r.created_at ?? 1,
      r.updated_at ?? 1,
      r.env ?? null,
      r.api_key ?? null,
      r.allow_attachments ?? 1,
      r.max_tool_calls ?? 8,
    );
  }
  raw.pragma('user_version = 2');
  migration0003.up(raw as never);
  return raw;
};

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-migration-test-'));
  dbFile = path.join(tmpDir, 'test.db');
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('migration0003 (mcp_servers config_json)', () => {
  it('converts a stdio row with args+env into config_json, preserving every field', () => {
    const raw = seedAndMigrate([
      {
        id: 's1',
        name: 'Echo',
        type: 'stdio',
        command: 'node x.js',
        args: JSON.stringify(['--flag']),
        env: JSON.stringify({ FOO: 'bar' }),
        enabled: 1,
        allow_attachments: 1,
        max_tool_calls: 8,
        created_at: 1,
        updated_at: 1,
      },
    ]);

    const row = raw.prepare('SELECT * FROM mcp_servers').get() as Record<string, unknown>;
    raw.close();

    expect(row).toMatchObject({ id: 's1', name: 'Echo', type: 'stdio', enabled: 1, created_at: 1, updated_at: 1 });
    expect(JSON.parse(row.config_json as string)).toEqual({
      type: 'stdio',
      command: 'node x.js',
      args: ['--flag'],
      env: { FOO: 'bar' },
    });
  });

  it('converts an http row with headers+apiKey+a non-default max_tool_calls, preserving disabled/attachment flags', () => {
    const raw = seedAndMigrate([
      {
        id: 's2',
        name: 'Web',
        type: 'http',
        url: 'https://x',
        headers: JSON.stringify({ 'X-A': '1' }),
        api_key: 'sk-1',
        enabled: 0,
        allow_attachments: 0,
        max_tool_calls: 3,
        created_at: 2,
        updated_at: 2,
      },
    ]);

    const row = raw.prepare('SELECT * FROM mcp_servers').get() as Record<string, unknown>;
    raw.close();

    expect(row).toMatchObject({ id: 's2', name: 'Web', type: 'http', enabled: 0, created_at: 2, updated_at: 2 });
    expect(JSON.parse(row.config_json as string)).toEqual({
      type: 'http',
      url: 'https://x',
      headers: { 'X-A': '1' },
      apiKey: 'sk-1',
      allowAttachments: false,
      maxToolCalls: 3,
    });
  });

  it('drops the old typed columns, leaving only the consolidated shape', () => {
    const raw = seedAndMigrate([
      { id: 's1', name: 'Echo', type: 'stdio', command: 'node x.js', enabled: 1, created_at: 1, updated_at: 1 },
    ]);

    const cols = (raw.prepare('PRAGMA table_info(mcp_servers)').all() as Array<{ name: string }>).map((c) => c.name);
    raw.close();

    expect(cols.sort()).toEqual(['config_json', 'created_at', 'enabled', 'id', 'name', 'type', 'updated_at']);
  });
});
