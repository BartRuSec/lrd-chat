import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { NewMcpServerInput } from '../types.js';
import { searchChatContent, resetFtsBrokenForTests } from './ftsSearch.js';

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

const { default: Database } = await import('better-sqlite3');
import * as db from './db.js';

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

const stdioInput = (over: Partial<NewMcpServerInput> = {}): NewMcpServerInput => ({
  name: 'Echo',
  type: 'stdio',
  command: 'node echo-server.mjs',
  enabled: true,
  ...over,
});

describe('mcp_servers CRUD', () => {
  it('addMcpServer creates a row and returns the server with id + timestamps', () => {
    const before = Date.now();
    const server = db.addMcpServer(stdioInput());
    const after = Date.now();
    expect(server.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(server.createdAt).toBeGreaterThanOrEqual(before);
    expect(server.createdAt).toBeLessThanOrEqual(after);
    expect(server.updatedAt).toBe(server.createdAt);
    expect(db.getMcpServer(server.id)).toEqual(server);
  });

  it('addMcpServer with maxToolCalls: 0 round-trips as 0 (falsy value must not collapse to the default)', () => {
    const server = db.addMcpServer(stdioInput({ maxToolCalls: 0 }));
    expect(server.maxToolCalls).toBe(0);
    expect(db.getMcpServer(server.id)?.maxToolCalls).toBe(0);
  });

  it('addMcpServer with maxToolCalls: 10000 round-trips as 10000 (no upper bound)', () => {
    const server = db.addMcpServer(stdioInput({ maxToolCalls: 10000 }));
    expect(server.maxToolCalls).toBe(10000);
    expect(db.getMcpServer(server.id)?.maxToolCalls).toBe(10000);
  });

  it('addMcpServer with the field absent stores and loads 8 (default)', () => {
    const server = db.addMcpServer(stdioInput());
    expect(server.maxToolCalls).toBe(8);
    expect(db.getMcpServer(server.id)?.maxToolCalls).toBe(8);
  });

  it('updateMcpServer changes maxToolCalls 8 → 0 → 42 across two updates', () => {
    const created = db.addMcpServer(stdioInput());
    expect(created.maxToolCalls).toBe(8);
    const toZero = db.updateMcpServer(created.id, stdioInput({ maxToolCalls: 0 }));
    expect(toZero?.maxToolCalls).toBe(0);
    const to42 = db.updateMcpServer(created.id, stdioInput({ maxToolCalls: 42 }));
    expect(to42?.maxToolCalls).toBe(42);
    expect(db.getMcpServer(created.id)?.maxToolCalls).toBe(42);
  });

  it('stdio: args round-trip through JSON storage', () => {
    const server = db.addMcpServer(stdioInput({ args: ['a.js', '--flag'] }));
    const loaded = db.getMcpServer(server.id);
    expect(loaded?.args).toEqual(['a.js', '--flag']);
    expect(loaded?.command).toBe('node echo-server.mjs');
  });

  it('http: headers round-trip through JSON storage', () => {
    const input: NewMcpServerInput = {
      name: 'Web',
      type: 'http',
      url: 'https://mcp.example.com/sse',
      headers: { Authorization: 'Bearer tok' },
      enabled: false,
    };
    const server = db.addMcpServer(input);
    const loaded = db.getMcpServer(server.id);
    expect(loaded?.url).toBe('https://mcp.example.com/sse');
    expect(loaded?.headers).toEqual({ Authorization: 'Bearer tok' });
    expect(loaded?.enabled).toBe(false);
  });

  it('env + apiKey round-trip through storage', () => {
    const server = db.addMcpServer(stdioInput({ env: { FOO: 'bar' }, apiKey: 'sk-1' }));
    const loaded = db.getMcpServer(server.id);
    expect(loaded?.env).toEqual({ FOO: 'bar' });
    expect(loaded?.apiKey).toBe('sk-1');
  });

  it('addMcpServer without env/apiKey loads both as undefined (legacy shape)', () => {
    const server = db.addMcpServer(stdioInput());
    const loaded = db.getMcpServer(server.id);
    expect(loaded?.env).toBeUndefined();
    expect(loaded?.apiKey).toBeUndefined();
  });

  it('updateMcpServer sets env + apiKey on an existing row', () => {
    const created = db.addMcpServer(stdioInput());
    const updated = db.updateMcpServer(created.id, stdioInput({ env: { A: '1' }, apiKey: 'sk-2' }));
    expect(updated?.env).toEqual({ A: '1' });
    expect(updated?.apiKey).toBe('sk-2');
    const loaded = db.getMcpServer(created.id);
    expect(loaded?.env).toEqual({ A: '1' });
    expect(loaded?.apiKey).toBe('sk-2');
  });

  it('updateMcpServer clears env/apiKey when passed undefined (columns NULL)', () => {
    const created = db.addMcpServer(stdioInput({ env: { A: '1' }, apiKey: 'sk-1' }));
    db.updateMcpServer(created.id, stdioInput());
    const loaded = db.getMcpServer(created.id);
    expect(loaded?.env).toBeUndefined();
    expect(loaded?.apiKey).toBeUndefined();
  });

  it('omitted args/headers load as undefined', () => {
    const server = db.addMcpServer(stdioInput());
    const loaded = db.getMcpServer(server.id);
    expect(loaded?.args).toBeUndefined();
    expect(loaded?.headers).toBeUndefined();
  });

  it('getAllMcpServers returns all rows in insertion order', () => {
    const a = db.addMcpServer(stdioInput({ name: 'A' }));
    const b = db.addMcpServer(stdioInput({ name: 'B' }));
    const c = db.addMcpServer(stdioInput({ name: 'C' }));
    expect(db.getAllMcpServers().map((s) => s.name)).toEqual(['A', 'B', 'C']);
    expect(db.getAllMcpServers().map((s) => s.id)).toEqual([a.id, b.id, c.id]);
  });

  it('getMcpServer returns null for unknown ids', () => {
    expect(db.getMcpServer('ghost')).toBeNull();
  });

  it('deleteMcpServer removes the row', () => {
    const server = db.addMcpServer(stdioInput());
    db.deleteMcpServer(server.id);
    expect(db.getMcpServer(server.id)).toBeNull();
    expect(db.getAllMcpServers()).toHaveLength(0);
  });

  it('setMcpServerEnabled updates the enabled column', () => {
    const server = db.addMcpServer(stdioInput());
    db.setMcpServerEnabled(server.id, false);
    expect(db.getMcpServer(server.id)?.enabled).toBe(false);
    db.setMcpServerEnabled(server.id, true);
    expect(db.getMcpServer(server.id)?.enabled).toBe(true);
  });

  it('updateMcpServer updates all fields, bumps updatedAt, preserves createdAt', () => {
    const created = db.addMcpServer(stdioInput({ args: ['a.js'] }));
    const createdAt = created.createdAt;
    const clock = Date.now() + 5000;
    const spy = vi.spyOn(Date, 'now').mockReturnValue(clock);
    try {
      const updated = db.updateMcpServer(created.id, {
        name: 'Renamed',
        type: 'stdio',
        command: 'node new.js',
        args: ['b.js', '--x'],
        url: undefined,
        headers: { H: 'v' },
        enabled: false,
      });
      expect(updated).not.toBeNull();
      expect(updated?.name).toBe('Renamed');
      expect(updated?.command).toBe('node new.js');
      expect(updated?.args).toEqual(['b.js', '--x']);
      expect(updated?.headers).toEqual({ H: 'v' });
      expect(updated?.enabled).toBe(false);
      expect(updated?.createdAt).toBe(createdAt);
      expect(updated?.updatedAt).toBe(clock);
      // Re-read from the DB round-trips the JSON fields identically.
      expect(db.getMcpServer(created.id)).toEqual(updated);
    } finally {
      spy.mockRestore();
    }
  });

  it('updateMcpServer type switch stdio→http nulls command/args and sets url', () => {
    const created = db.addMcpServer(stdioInput({ command: 'node x.js', args: ['a'] }));
    const updated = db.updateMcpServer(created.id, {
      name: created.name,
      type: 'http',
      url: 'https://mcp.example.com/sse',
      headers: { Authorization: 'Bearer tok' },
      enabled: true,
    });
    expect(updated?.type).toBe('http');
    expect(updated?.command).toBeUndefined();
    expect(updated?.args).toBeUndefined();
    expect(updated?.url).toBe('https://mcp.example.com/sse');
    expect(updated?.headers).toEqual({ Authorization: 'Bearer tok' });
  });

  it('updateMcpServer returns null for unknown ids without touching existing rows', () => {
    const created = db.addMcpServer(stdioInput());
    expect(db.updateMcpServer('ghost', stdioInput({ name: 'Nope' }))).toBeNull();
    expect(db.getMcpServer(created.id)).toEqual(created);
    expect(db.getAllMcpServers()).toHaveLength(1);
  });

  it('getAllMcpServers reflects an update', () => {
    const created = db.addMcpServer(stdioInput({ name: 'A' }));
    db.updateMcpServer(created.id, { ...stdioInput(), name: 'A2' });
    expect(db.getAllMcpServers().map((srv) => srv.name)).toEqual(['A2']);
  });
});

/** Creates a raw legacy v1 DB (unversioned tables, v1 messages layout). */
const createLegacyV1 = (file: string): InstanceType<typeof Database> => {
  const d = new Database(file);
  d.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      model TEXT NOT NULL,
      system_prompt TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER
    );
    CREATE TABLE attachments (
      id TEXT PRIMARY KEY,
      message_id TEXT,
      filename TEXT,
      mime_type TEXT,
      data BLOB,
      size INTEGER
    );
  `);
  return d;
};

/** Creates a raw v4 DB (v3 tables + v4-shaped mcp_servers) at user_version 4. */
const createV4Db = (file: string): InstanceType<typeof Database> => {
  const d = new Database(file);
  d.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, model TEXT NOT NULL,
      system_prompt TEXT, created_at INTEGER, updated_at INTEGER
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      role TEXT NOT NULL, content TEXT NOT NULL, model TEXT, created_at INTEGER
    );
    CREATE TABLE attachments (
      id TEXT PRIMARY KEY, message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
      filename TEXT, mime_type TEXT, data BLOB, size INTEGER
    );
    CREATE TABLE mcp_servers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('stdio', 'http')),
      command TEXT, args TEXT, url TEXT, headers TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER, updated_at INTEGER
    );
  `);
  d.pragma('user_version = 4');
  return d;
};

/** Seeds a legacy DB at a specific user_version with the matching schema. */
const seedVersioned = (file: string, version: number, tables: 'v1' | 'v2' | 'v3'): InstanceType<typeof Database> => {
  const d = version === 0 ? createLegacyV1(file) : new Database(file);
  if (tables === 'v1' && version !== 0) {
    d.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, model TEXT NOT NULL,
        system_prompt TEXT, created_at INTEGER, updated_at INTEGER
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER
      );
      CREATE TABLE attachments (
        id TEXT PRIMARY KEY, message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
        filename TEXT, mime_type TEXT, data BLOB, size INTEGER
      );
    `);
  } else if (tables === 'v2') {
    d.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, model TEXT NOT NULL,
        system_prompt TEXT, created_at INTEGER, updated_at INTEGER
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);
      CREATE TABLE attachments (
        id TEXT PRIMARY KEY, message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
        filename TEXT, mime_type TEXT, data BLOB, size INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);
    `);
  } else if (tables === 'v3') {
    d.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, model TEXT NOT NULL,
        system_prompt TEXT, created_at INTEGER, updated_at INTEGER
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL, content TEXT NOT NULL, model TEXT, created_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);
      CREATE TABLE attachments (
        id TEXT PRIMARY KEY, message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
        filename TEXT, mime_type TEXT, data BLOB, size INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);
    `);
  }
  d.pragma(`user_version = ${version}`);
  return d;
};

const tableNames = (d: InstanceType<typeof Database>): string[] =>
  (d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>)
    .map((row) => row.name)
    .sort();

const userVersion = (d: InstanceType<typeof Database>): number =>
  d.pragma('user_version', { simple: true }) as number;

describe('initSchema — fresh install', () => {
  it('creates the full v12 schema including mcp_servers, the extraction cache, messages_fts and categories', () => {
    const file = path.join(tmpDir, 'fresh.db');
    const d = new Database(file);
    db.initSchema(d);
    expect(userVersion(d)).toBe(12);
    expect(tableNames(d)).toContain('mcp_servers');
    // The FTS5 shadow table is a virtual table, but it still appears in
    // sqlite_master with type = 'table' — the existing helper sees it.
    expect(tableNames(d)).toContain('messages_fts');
    const sessionCols = (d.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map((r) => r.name);
    expect(sessionCols).toContain('sort_order');
    const cols = (d.prepare('PRAGMA table_info(mcp_servers)').all() as Array<{ name: string }>).map((r) => r.name);
    expect(cols).toContain('env');
    expect(cols).toContain('api_key');
    expect(cols).toContain('max_tool_calls');
    d.close();
  });

  it('is a no-op when the schema is already at v12', () => {
    const file = path.join(tmpDir, 'fresh2.db');
    const d = new Database(file);
    db.initSchema(d);
    db.initSchema(d); // second run must early-return without error
    expect(userVersion(d)).toBe(12);
    d.close();
  });
});

describe('initSchema — legacy migrations', () => {
  it('unversioned legacy DB (v0 with tables) migrates to v12 with mcp_servers, data intact', () => {
    const file = path.join(tmpDir, 'legacy0.db');
    const d = createLegacyV1(file);
    d.prepare('INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('s1', 'Old Chat', 'gpt-4', '', 1, 1);
    d.prepare('INSERT INTO messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('m1', 's1', 'user', 'hello', 1);
    d.pragma('user_version = 0');

    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    expect(tableNames(d)).toContain('mcp_servers');
    const sessions = d.prepare('SELECT id, name FROM sessions').all() as Array<{ id: string; name: string }>;
    expect(sessions).toEqual([{ id: 's1', name: 'Old Chat' }]);
    const messages = d.prepare('SELECT id, content, model FROM messages').all() as Array<{ id: string; content: string; model: null }>;
    expect(messages).toEqual([{ id: 'm1', content: 'hello', model: null }]);
    d.close();
  });

  it('v1 DB migrates to v12 with mcp_servers', () => {
    const file = path.join(tmpDir, 'legacy1.db');
    const d = seedVersioned(file, 1, 'v1');
    d.prepare('INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('s1', 'V1 Chat', 'gpt-4', '', 1, 1);

    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    expect(tableNames(d)).toContain('mcp_servers');
    expect((d.prepare('SELECT name FROM sessions').all() as Array<{ name: string }>)[0].name).toBe('V1 Chat');
    d.close();
  });

  it('v2 DB migrates to v12 with mcp_servers', () => {
    const file = path.join(tmpDir, 'legacy2.db');
    const d = seedVersioned(file, 2, 'v2');
    d.prepare('INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('s1', 'V2 Chat', 'gpt-4', '', 1, 1);
    d.prepare('INSERT INTO messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('m1', 's1', 'user', 'hi', 1);

    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    expect(tableNames(d)).toContain('mcp_servers');
    // v2→v3 added the model column
    const cols = (d.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('model');
    d.close();
  });

  it('v3 DB migrates to v12 with mcp_servers', () => {
    const file = path.join(tmpDir, 'legacy3.db');
    const d = seedVersioned(file, 3, 'v3');
    d.prepare('INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('s1', 'V3 Chat', 'gpt-4', '', 1, 1);
    d.prepare('INSERT INTO messages (id, session_id, role, content, model, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('m1', 's1', 'assistant', 'hi', 'gpt-4', 1);

    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    expect(tableNames(d)).toContain('mcp_servers');
    const msgs = d.prepare('SELECT model FROM messages').all() as Array<{ model: string }>;
    expect(msgs[0].model).toBe('gpt-4');
    d.close();
  });

  it('migrateV3ToV4 is idempotent (running initSchema twice is safe)', () => {
    const file = path.join(tmpDir, 'idempotent.db');
    const d = seedVersioned(file, 3, 'v3');
    db.initSchema(d);
    db.initSchema(d);
    expect(userVersion(d)).toBe(12);
    expect(tableNames(d)).toContain('mcp_servers');
    d.close();
  });

  it('v4 DB migrates to v12 adding env/api_key, extraction and attachment-access columns, existing row intact', () => {
    const file = path.join(tmpDir, 'legacy4.db');
    const d = createV4Db(file);
    d.prepare(
      'INSERT INTO mcp_servers (id, name, type, command, args, url, headers, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('c1', 'Legacy', 'stdio', 'node x.js', '["a"]', null, null, 1, 1, 1);

    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    const cols = (d.prepare('PRAGMA table_info(mcp_servers)').all() as Array<{ name: string }>).map((r) => r.name);
    expect(cols).toContain('env');
    expect(cols).toContain('api_key');
    const row = d
      .prepare('SELECT name, command, args, env, api_key FROM mcp_servers WHERE id = ?')
      .get('c1') as { name: string; command: string; args: string; env: null; api_key: null };
    expect(row.name).toBe('Legacy');
    expect(row.command).toBe('node x.js');
    expect(row.args).toBe('["a"]');
    expect(row.env).toBeNull();
    expect(row.api_key).toBeNull();
    d.close();
  });

  it('v5 DB migrates to v12 adding the extraction cache, attachment row intact', () => {
    const file = path.join(tmpDir, 'legacy5.db');
    const d = createV4Db(file);
    d.exec('ALTER TABLE mcp_servers ADD COLUMN env TEXT; ALTER TABLE mcp_servers ADD COLUMN api_key TEXT;');
    d.prepare('INSERT INTO sessions (id, name, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('s1', 'S', 'm', 1, 1);
    d.prepare('INSERT INTO messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('m1', 's1', 'user', 'hi', 1);
    d.prepare('INSERT INTO attachments (id, message_id, filename, mime_type, data, size) VALUES (?, ?, ?, ?, ?, ?)')
      .run('a1', 'm1', 'doc.pdf', 'application/pdf', Buffer.from('%PDF'), 4);
    d.pragma('user_version = 5');

    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    const cols = (d.prepare('PRAGMA table_info(attachments)').all() as Array<{ name: string }>).map((r) => r.name);
    expect(cols).toContain('extracted_text');
    expect(cols).toContain('extracted_by');
    const row = d
      .prepare('SELECT filename, size, extracted_text, extracted_by FROM attachments WHERE id = ?')
      .get('a1') as { filename: string; size: number; extracted_text: null; extracted_by: null };
    expect(row.filename).toBe('doc.pdf');
    expect(row.size).toBe(4);
    expect(row.extracted_text).toBeNull();
    expect(row.extracted_by).toBeNull();
    d.close();
  });

  it('v6 DB migrates to v12 adding mcp_servers.allow_attachments, defaulting to on', () => {
    const file = path.join(tmpDir, 'legacy6.db');
    const d = createV4Db(file);
    d.exec('ALTER TABLE mcp_servers ADD COLUMN env TEXT; ALTER TABLE mcp_servers ADD COLUMN api_key TEXT;');
    d.exec('ALTER TABLE attachments ADD COLUMN extracted_text TEXT; ALTER TABLE attachments ADD COLUMN extracted_by TEXT;');
    d.prepare(
      'INSERT INTO mcp_servers (id, name, type, command, args, url, headers, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('c1', 'Tika', 'stdio', 'mcp-wrapper', null, null, null, 1, 1, 1);
    d.pragma('user_version = 6');

    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    const cols = (d.prepare('PRAGMA table_info(mcp_servers)').all() as Array<{ name: string }>).map((r) => r.name);
    expect(cols).toContain('allow_attachments');
    // An existing server keeps working on attachments — the default is on.
    const row = d.prepare('SELECT name, allow_attachments FROM mcp_servers WHERE id = ?').get('c1') as {
      name: string;
      allow_attachments: number;
    };
    expect(row.name).toBe('Tika');
    expect(row.allow_attachments).toBe(1);
    d.close();
  });

  it('v7 DB migrates to v12 adding mcp_servers.max_tool_calls, legacy row defaults to 8', () => {
    const file = path.join(tmpDir, 'legacy7.db');
    const d = createV4Db(file);
    d.exec('ALTER TABLE mcp_servers ADD COLUMN env TEXT; ALTER TABLE mcp_servers ADD COLUMN api_key TEXT;');
    d.exec('ALTER TABLE attachments ADD COLUMN extracted_text TEXT; ALTER TABLE attachments ADD COLUMN extracted_by TEXT;');
    d.exec('ALTER TABLE mcp_servers ADD COLUMN allow_attachments INTEGER NOT NULL DEFAULT 1;');
    d.prepare(
      'INSERT INTO mcp_servers (id, name, type, command, args, url, headers, env, api_key, enabled, allow_attachments, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('c1', 'Legacy', 'stdio', 'node x.js', null, null, null, null, null, 1, 1, 1, 1);
    d.pragma('user_version = 7');

    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    const cols = (d.prepare('PRAGMA table_info(mcp_servers)').all() as Array<{ name: string }>).map((r) => r.name);
    expect(cols).toContain('max_tool_calls');
    // The existing server keeps the default 8 — the value the app applied
    // while the cap was hardcoded, so behaviour is unchanged for old rows.
    const row = d.prepare('SELECT name, max_tool_calls FROM mcp_servers WHERE id = ?').get('c1') as {
      name: string;
      max_tool_calls: number;
    };
    expect(row.name).toBe('Legacy');
    expect(row.max_tool_calls).toBe(8);
    d.close();
  });


  it('v8 DB migrates to v12 adding messages_fts, backfilling user/assistant rows only', () => {
    const file = path.join(tmpDir, 'legacy8.db');
    const d = createV4Db(file);
    d.exec('ALTER TABLE mcp_servers ADD COLUMN env TEXT; ALTER TABLE mcp_servers ADD COLUMN api_key TEXT;');
    d.exec('ALTER TABLE attachments ADD COLUMN extracted_text TEXT; ALTER TABLE attachments ADD COLUMN extracted_by TEXT;');
    d.exec('ALTER TABLE mcp_servers ADD COLUMN allow_attachments INTEGER NOT NULL DEFAULT 1;');
    d.exec('ALTER TABLE mcp_servers ADD COLUMN max_tool_calls INTEGER NOT NULL DEFAULT 8;');
    d.prepare('INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('s1', 'Legacy Chat', 'gpt-4', '', 1, 1);
    d.prepare('INSERT INTO messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('m1', 's1', 'user', 'alpha-needle text', 1);
    d.prepare('INSERT INTO messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('m2', 's1', 'assistant', 'beta-needle text', 1);
    d.prepare('INSERT INTO messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('m3', 's1', 'system', 'gamma-needle text', 1);
    d.pragma('user_version = 8');

    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    expect(tableNames(d)).toContain('messages_fts');
    // The backfill indexed the PRE-EXISTING user/assistant rows…
    const alphaHits = searchChatContent(d, 'alpha-needle');
    expect(alphaHits).toHaveLength(1);
    expect(alphaHits[0].sessionId).toBe('s1');
    expect(searchChatContent(d, 'beta-needle')).toHaveLength(1);
    // …and never the system row.
    expect(searchChatContent(d, 'gamma-needle')).toEqual([]);
    d.close();
  });

  it('throws on an unsupported future version', () => {
    const file = path.join(tmpDir, 'future.db');
    const d = new Database(file);
    d.pragma('user_version = 99');
    expect(() => db.initSchema(d)).toThrow('Unsupported database schema version: 99');
    d.close();
  });
});

describe('sessions — sort_order (schema v10)', () => {
  it('v9 → v10 → v11 → v12 chain: the v10 sort_order backfill freezes the current updated_at DESC order (id ASC tie-break), landing at v12', () => {
    const file = path.join(tmpDir, 'backfill.db');
    const d = createV4Db(file);
    const ins = d.prepare(
      'INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    );
    ins.run('s1', 'A', 'gpt-4', '', 1, 100);
    ins.run('s2', 'B', 'gpt-4', '', 1, 200);
    ins.run('s3', 'C', 'gpt-4', '', 1, 300);
    ins.run('s4', 'D', 'gpt-4', '', 1, 300);
    d.pragma('user_version = 9');

    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    // Time-desc freeze: s3/s4 tie on updated_at → id ASC breaks the tie.
    const rows = d
      .prepare('SELECT id, sort_order FROM sessions ORDER BY sort_order ASC')
      .all() as Array<{ id: string; sort_order: number }>;
    expect(rows).toEqual([
      { id: 's3', sort_order: 0 },
      { id: 's4', sort_order: 1 },
      { id: 's2', sort_order: 2 },
      { id: 's1', sort_order: 3 },
    ]);
    d.close();
  });

  it('createSession lands on top (0 for the first, MIN(sort_order) - 1 after)', () => {
    const a = db.createSession({ id: 'a', name: 'A', model: 'gpt-4', systemPrompt: '' });
    const b = db.createSession({ id: 'b', name: 'B', model: 'gpt-4', systemPrompt: '' });
    const c = db.createSession({ id: 'c', name: 'C', model: 'gpt-4', systemPrompt: '' });
    expect(db.getAllSessions().map((s) => s.id)).toEqual([c.id, b.id, a.id]);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions')
      .all() as Array<{ id: string; sort_order: number }>;
    const byId = new Map(raw.map((r) => [r.id, r.sort_order]));
    expect(byId.get('a')).toBe(0);
    expect(byId.get('b')).toBe(-1);
    expect(byId.get('c')).toBe(-2);
  });

  it('getAllSessions orders by sort_order, not updated_at (rename does not move a session)', () => {
    const a = db.createSession({ id: 'a', name: 'A', model: 'gpt-4', systemPrompt: '' });
    db.createSession({ id: 'b', name: 'B', model: 'gpt-4', systemPrompt: '' });
    db.createSession({ id: 'c', name: 'C', model: 'gpt-4', systemPrompt: '' });
    // Bumps a.updated_at to now — under the old ordering this would jump to top.
    db.renameSession(a.id, 'Renamed A');
    expect(db.getAllSessions().map((s) => s.id)).toEqual(['c', 'b', 'a']);
  });

  it('reorderSessions rewrites positions 0..n-1 over the provided ids (top-first)', () => {
    const a = db.createSession({ id: 'a', name: 'A', model: 'gpt-4', systemPrompt: '' });
    const b = db.createSession({ id: 'b', name: 'B', model: 'gpt-4', systemPrompt: '' });
    const c = db.createSession({ id: 'c', name: 'C', model: 'gpt-4', systemPrompt: '' });
    expect(db.getAllSessions().map((s) => s.id)).toEqual([c.id, b.id, a.id]);

    db.reorderSessions([a.id, c.id, b.id]);

    expect(db.getAllSessions().map((s) => s.id)).toEqual([a.id, c.id, b.id]);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions')
      .all() as Array<{ id: string; sort_order: number }>;
    const byId = new Map(raw.map((r) => [r.id, r.sort_order]));
    expect(byId.get('a')).toBe(0);
    expect(byId.get('c')).toBe(1);
    expect(byId.get('b')).toBe(2);
  });

  it('reorderSessions with a partial list keeps the omitted session on top', () => {
    db.createSession({ id: 'a', name: 'A', model: 'gpt-4', systemPrompt: '' });
    db.createSession({ id: 'b', name: 'B', model: 'gpt-4', systemPrompt: '' });
    db.createSession({ id: 'c', name: 'C', model: 'gpt-4', systemPrompt: '' });
    // Visible order is [C, B, A]; omitting C keeps its negative sort_order ahead.
    db.reorderSessions(['a', 'b']);
    expect(db.getAllSessions().map((s) => s.id)).toEqual(['c', 'a', 'b']);
  });

  it('reorderSessions with an unknown id throws in the pre-check and leaves the order untouched', () => {
    db.createSession({ id: 'a', name: 'A', model: 'gpt-4', systemPrompt: '' });
    db.createSession({ id: 'b', name: 'B', model: 'gpt-4', systemPrompt: '' });
    db.createSession({ id: 'c', name: 'C', model: 'gpt-4', systemPrompt: '' });

    expect(() => db.reorderSessions(['a', 'nope'])).toThrow('unknown session id');

    // The check runs BEFORE BEGIN — nothing was written, order unchanged.
    expect(db.getAllSessions().map((s) => s.id)).toEqual(['c', 'b', 'a']);
  });

  it('deleting a session preserves the others relative order and values (no renumbering)', () => {
    db.createSession({ id: 'a', name: 'A', model: 'gpt-4', systemPrompt: '' });
    db.createSession({ id: 'b', name: 'B', model: 'gpt-4', systemPrompt: '' });
    db.createSession({ id: 'c', name: 'C', model: 'gpt-4', systemPrompt: '' });
    db.createSession({ id: 'd', name: 'D', model: 'gpt-4', systemPrompt: '' });
    db.reorderSessions(['c', 'a', 'd', 'b']);
    expect(db.getAllSessions().map((s) => s.id)).toEqual(['c', 'a', 'd', 'b']);

    db.deleteSession('a');

    expect(db.getAllSessions().map((s) => s.id)).toEqual(['c', 'd', 'b']);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions')
      .all() as Array<{ id: string; sort_order: number }>;
    const byId = new Map(raw.map((r) => [r.id, r.sort_order]));
    // Gap at 1 is fine — ordering is by value, not index.
    expect(byId.get('c')).toBe(0);
    expect(byId.get('d')).toBe(2);
    expect(byId.get('b')).toBe(3);
  });
});

describe('categories — schema v12', () => {
  // ── schema lines — RAW handle (DDL shape only; no FK/CRUD assertions) ───

  it('fresh install: user_version 12, categories table (+ collapsed column) + sessions.category_id column', () => {
    const file = path.join(tmpDir, 'fresh-cat.db');
    const d = new Database(file);
    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    expect(tableNames(d)).toContain('categories');
    const sessionCols = (d.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>)
      .map((c) => c.name);
    expect(sessionCols).toContain('category_id');
    d.close();
  });

  it('v10 → v12: categories table created, every existing session keeps its data with category_id NULL', () => {
    const file = path.join(tmpDir, 'v10-migrate.db');
    const d = createV4Db(file);
    const ins = d.prepare(
      'INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    );
    ins.run('s1', 'A', 'gpt-4', '', 1, 100);
    ins.run('s2', 'B', 'gpt-4', '', 1, 200);
    // The v10 sessions shape: sort_order present, already backfilled.
    d.exec('ALTER TABLE sessions ADD COLUMN sort_order INTEGER;');
    d.prepare('UPDATE sessions SET sort_order = 0 WHERE id = ?').run('s2');
    d.prepare('UPDATE sessions SET sort_order = 1 WHERE id = ?').run('s1');
    d.pragma('user_version = 10');

    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    expect(tableNames(d)).toContain('categories');
    const rows = d
      .prepare('SELECT id, category_id, sort_order FROM sessions ORDER BY sort_order ASC')
      .all() as Array<{ id: string; category_id: string | null; sort_order: number }>;
    expect(rows).toEqual([
      { id: 's2', category_id: null, sort_order: 0 },
      { id: 's1', category_id: null, sort_order: 1 },
    ]);
    d.close();
  });

  it('legacy v9 → v12 chain lands at v12 with NULL category_ids', () => {
    const file = path.join(tmpDir, 'v9-chain.db');
    const d = seedVersioned(file, 9, 'v3');
    d.prepare(
      'INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('s1', 'A', 'gpt-4', '', 1, 100);

    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    expect(tableNames(d)).toContain('categories');
    const row = d
      .prepare('SELECT id, category_id FROM sessions WHERE id = ?')
      .get('s1') as { id: string; category_id: string | null };
    expect(row.category_id).toBeNull();
    d.close();
  });

  it('v11 DB migrates to v12 adding categories.collapsed, defaulting to expanded', () => {
    const file = path.join(tmpDir, 'v11-migrate.db');
    const d = new Database(file);
    db.initSchema(d); // build the full v12 shape…
    // …seed a category, then downgrade the handle to a v11 shape (drop the
    // v12 column, reset the version) — the v11→v12 delta must re-add it.
    d.prepare('INSERT INTO categories (id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('c1', 'Work', 0, 1, 1);
    d.exec('ALTER TABLE categories DROP COLUMN collapsed;');
    d.pragma('user_version = 11');

    db.initSchema(d);

    expect(userVersion(d)).toBe(12);
    // The pre-existing row survives with the v12 default (expanded).
    const row = d
      .prepare('SELECT id, name, sort_order, collapsed FROM categories WHERE id = ?')
      .get('c1') as { id: string; name: string; sort_order: number; collapsed: number };
    expect(row).toEqual({ id: 'c1', name: 'Work', sort_order: 0, collapsed: 0 });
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
    const s = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    const updated = db.setSessionCategory(s.id, cat.id);
    expect(updated.categoryId).toBe(cat.id);
    expect(db.getAllSessions().find((x) => x.id === s.id)?.categoryId).toBe(cat.id);
  });

  it('setSessionCategory with null unassigns (back to top level)', () => {
    const s = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    db.setSessionCategory(s.id, cat.id);
    const updated = db.setSessionCategory(s.id, null);
    expect(updated.categoryId).toBeNull();
    expect(db.getSession(s.id)?.categoryId).toBeNull();
  });

  it('setSessionCategory unknown session id throws; unknown category id throws (row untouched)', () => {
    const s = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    expect(() => db.setSessionCategory('ghost', cat.id)).toThrow(
      "setSessionCategory: unknown session id 'ghost'",
    );
    expect(() => db.setSessionCategory(s.id, 'ghost')).toThrow(
      "setSessionCategory: unknown category id 'ghost'",
    );
    expect(db.getSession(s.id)?.categoryId).toBeNull();
  });

  it('setSessionCategory does not bump updated_at (assignment is not activity)', () => {
    const s = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const pre = db.getSession(s.id)?.updatedAt;
    const cat = db.createCategory('Work');
    const updated = db.setSessionCategory(s.id, cat.id);
    expect(updated.updatedAt).toBe(pre);
    expect(db.getSession(s.id)?.updatedAt).toBe(pre);
  });

  it('setSessionCategory appends at the END of the destination list (sort_order = MAX + 1)', () => {
    // Two sessions already in the category (sort_order 0, 1 in the flat
    // list); the mover must land AFTER both.
    const s1 = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = db.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const mover = db.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    db.setSessionCategory(s1.id, cat.id);
    db.setSessionCategory(s2.id, cat.id);

    const updated = db.setSessionCategory(mover.id, cat.id);

    expect(updated.categoryId).toBe(cat.id);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions WHERE category_id = ? ORDER BY sort_order ASC')
      .all(cat.id) as Array<{ id: string; sort_order: number }>;
    // Reads back LAST inside the category, with sort_order = list MAX + 1.
    expect(raw.map((r) => r.id)).toEqual([s1.id, s2.id, mover.id]);
    expect(raw[2].sort_order).toBe(Math.max(raw[0].sort_order, raw[1].sort_order) + 1);
  });

  it('setSessionCategory to null appends at the end of the top-level subsequence', () => {
    const s1 = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = db.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const mover = db.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    db.setSessionCategory(mover.id, cat.id);
    db.setSessionCategory(s1.id, cat.id);

    db.setSessionCategory(mover.id, null);

    // Top level now holds only s2 (s1 moved into the category) — the mover
    // appends AFTER it.
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions WHERE category_id IS NULL ORDER BY sort_order ASC')
      .all() as Array<{ id: string; sort_order: number }>;
    expect(raw.map((r) => r.id)).toEqual([s2.id, mover.id]);
  });

  it('setSessionCategory into an EMPTY category lands at sort_order 0', () => {
    const mover = db.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Empty');

    const updated = db.setSessionCategory(mover.id, cat.id);

    expect(updated.categoryId).toBe(cat.id);
    const raw = db
      .getDb()
      .prepare('SELECT sort_order FROM sessions WHERE id = ?')
      .get(mover.id) as { sort_order: number };
    expect(raw.sort_order).toBe(0);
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
    const s1 = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = db.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const s3 = db.createSession({ id: 's3', name: 'S3', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    const other = db.createCategory('Other');
    db.setSessionCategory(s1.id, cat.id);
    db.setSessionCategory(s2.id, cat.id);
    db.setSessionCategory(s3.id, other.id);

    db.deleteCategory(cat.id, 'only');

    expect(db.getCategory(cat.id)).toBeNull();
    const all = db.getAllSessions();
    expect(all).toHaveLength(3);
    expect(all.find((x) => x.id === s1.id)?.categoryId).toBeNull();
    expect(all.find((x) => x.id === s2.id)?.categoryId).toBeNull();
    expect(all.find((x) => x.id === s3.id)?.categoryId).toBe(other.id);
  });

  it("deleteCategory('with-sessions') removes the sessions, their messages and FTS rows; others untouched", () => {
    const s1 = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = db.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const top = db.createSession({ id: 'top', name: 'Top', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    db.setSessionCategory(s1.id, cat.id);
    db.setSessionCategory(s2.id, cat.id);
    db.addMessage({ id: 'm1', sessionId: s1.id, role: 'user', content: 'hello work' });
    db.addMessage({ id: 'm2', sessionId: s2.id, role: 'assistant', content: 'hi there' });
    db.addMessage({ id: 'm3', sessionId: top.id, role: 'user', content: 'stay safe' });

    db.deleteCategory(cat.id, 'with-sessions');

    expect(db.getCategory(cat.id)).toBeNull();
    expect(db.getAllSessions().map((x) => x.id)).toEqual(['top']);
    // FTS rows for the deleted sessions are gone; the survivor is still searchable.
    expect(db.searchSessionsByContent('hello work')).toHaveLength(0);
    expect(db.searchSessionsByContent('stay safe')).toHaveLength(1);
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

describe('chat content search — FTS5 (real SQLite, node:sqlite shim — no skip)', () => {
  // The ftsBroken flag is module state — reset it between tests so one
  // scenario's degradation can never leak into the next (isolate-safe).
  beforeEach(() => {
    resetFtsBrokenForTests();
  });

  it('addMessage indexes user and assistant rows immediately, excludes system rows', () => {
    const session = db.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'hello world from user' });
    db.addMessage({ id: 'm2', sessionId: session.id, role: 'assistant', content: 'hello world from assistant' });
    db.addMessage({ id: 'm3', sessionId: session.id, role: 'system', content: '⏹ Generation stopped' });

    const hits = db.searchSessionsByContent('hello world');
    expect(hits).toHaveLength(1);
    expect(hits[0].sessionId).toBe(session.id);
    expect(hits[0].matchCount).toBe(2);
    expect(hits[0].snippet).toContain('hello world');

    // System markers are never indexed.
    expect(db.searchSessionsByContent('Generation stopped')).toEqual([]);
  });

  it('deleteSession removes the FTS rows too (explicit BEGIN/COMMIT path)', () => {
    const s1 = db.createSession({ id: 's1', name: 'Gone', model: 'gpt-4', systemPrompt: '' });
    const s2 = db.createSession({ id: 's2', name: 'Kept', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm1', sessionId: s1.id, role: 'user', content: 'delete-me-phrase here' });
    db.addMessage({ id: 'm2', sessionId: s2.id, role: 'user', content: 'keep-me-phrase here' });
    expect(db.searchSessionsByContent('delete-me-phrase')).toHaveLength(1);

    db.deleteSession(s1.id);

    expect(db.searchSessionsByContent('delete-me-phrase')).toEqual([]);
    expect(db.searchSessionsByContent('keep-me-phrase')).toHaveLength(1);
    expect(db.getSession(s1.id)).toBeNull();
  });

  it('matches a substring inside a word via the trigram index', () => {
    const session = db.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'hello world' });
    const hits = db.searchSessionsByContent('ell');
    expect(hits).toHaveLength(1);
    expect(hits[0].matchCount).toBe(1);
  });

  it('a 2-char query falls back to LIKE and still finds the row', () => {
    const session = db.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'hello world' });
    const hits = db.searchSessionsByContent('wo');
    expect(hits).toHaveLength(1);
    expect(hits[0].sessionId).toBe(session.id);
  });

  it('is case-insensitive in both directions', () => {
    const session = db.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'Hello world' });
    expect(db.searchSessionsByContent('HELLO')).toHaveLength(1);
    expect(db.searchSessionsByContent('hello')).toHaveLength(1);
  });

  it('requires phrase adjacency (true substring, not a word set)', () => {
    const sa = db.createSession({ id: 'sa', name: 'A', model: 'gpt-4', systemPrompt: '' });
    const sb = db.createSession({ id: 'sb', name: 'B', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm1', sessionId: sa.id, role: 'user', content: 'foo bar together' });
    db.addMessage({ id: 'm2', sessionId: sb.id, role: 'user', content: 'foo baz bar' });
    const hits = db.searchSessionsByContent('foo bar');
    expect(hits).toHaveLength(1);
    expect(hits[0].sessionId).toBe('sa');
    expect(hits[0].matchCount).toBe(1);
  });

  it('handles special characters without FTS syntax errors', () => {
    const session = db.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'C++ (fast) * 50%' });
    const hits = db.searchSessionsByContent('C++ (fast) * 50%');
    expect(hits).toHaveLength(1);
    expect(hits[0].snippet).toContain('C++');
  });

  it('finds content that contains double quotes (""-doubling escape)', () => {
    const session = db.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'say "hi there" now' });
    const hits = db.searchSessionsByContent('say "hi there" now');
    expect(hits).toHaveLength(1);
    expect(hits[0].snippet).toContain('hi there');
  });

  it('empty and whitespace-only queries return no hits', () => {
    const session = db.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'anything' });
    expect(db.searchSessionsByContent('')).toEqual([]);
    expect(db.searchSessionsByContent('   ')).toEqual([]);
  });

  it('returns matchCount and a snippet from the FIRST matching message (rowid order)', () => {
    const session = db.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'first zebra crossing text' });
    db.addMessage({ id: 'm2', sessionId: session.id, role: 'user', content: 'second zebra crossing text' });
    db.addMessage({ id: 'm3', sessionId: session.id, role: 'user', content: 'unrelated text' });
    const hits = db.searchSessionsByContent('zebra crossing');
    expect(hits).toHaveLength(1);
    expect(hits[0].sessionId).toBe(session.id);
    expect(hits[0].matchCount).toBe(2);
    expect(hits[0].snippet).toContain('zebra crossing');
    expect(hits[0].snippet).toContain('first');
  });

  it('searches 10,000 seeded messages in < 2000 ms (inverted index, not a scan)', { timeout: 20000 }, () => {
    const needle = 'needle-phrase-xyz';
    // The distinctive phrase appears in exactly 5 messages — one per session.
    const needleSessions = new Set([7, 23, 42, 55, 91]);
    for (let i = 0; i < 100; i += 1) {
      const session = db.createSession({ id: `scale-s${i}`, name: `Scale ${i}`, model: 'gpt-4', systemPrompt: '' });
      for (let j = 0; j < 100; j += 1) {
        const content =
          needleSessions.has(i) && j === 50
            ? `Filling line fifty with the ${needle} for session ${i}.`
            : `Filling line ${j} of session ${i} — deterministic filler text, no needle.`;
        db.addMessage({
          id: `scale-m${i}-${j}`,
          sessionId: session.id,
          role: j % 2 === 0 ? 'user' : 'assistant',
          content,
        });
      }
    }
    // 100 sessions × 100 messages = 10,000 rows, all through the REAL
    // write path (createSession + addMessage incl. the FTS insert).

    // The clock starts AFTER the seed completes — the seed cost is never
    // counted; the bound is on the search itself.
    const startedAt = performance.now();
    const hits = db.searchSessionsByContent(needle);
    const durationMs = performance.now() - startedAt;

    const expected = [...needleSessions].map((i) => `scale-s${i}`).sort();
    expect(hits).toHaveLength(5);
    for (const hit of hits) {
      expect(hit.matchCount).toBe(1);
      expect(hit.snippet).toContain(needle);
    }
    expect(hits.map((h) => h.sessionId).sort()).toEqual(expected);
    expect(durationMs).toBeLessThan(2000);
  });
});
