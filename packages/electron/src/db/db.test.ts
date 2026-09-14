import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { NewMcpServerInput } from '../types.js';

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
  it('creates the full v4 schema including mcp_servers', () => {
    const file = path.join(tmpDir, 'fresh.db');
    const d = new Database(file);
    db.initSchema(d);
    expect(userVersion(d)).toBe(4);
    expect(tableNames(d)).toContain('mcp_servers');
    d.close();
  });

  it('is a no-op when the schema is already at v4', () => {
    const file = path.join(tmpDir, 'fresh2.db');
    const d = new Database(file);
    db.initSchema(d);
    db.initSchema(d); // second run must early-return without error
    expect(userVersion(d)).toBe(4);
    d.close();
  });
});

describe('initSchema — legacy migrations', () => {
  it('unversioned legacy DB (v0 with tables) migrates to v4 with mcp_servers, data intact', () => {
    const file = path.join(tmpDir, 'legacy0.db');
    const d = createLegacyV1(file);
    d.prepare('INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('s1', 'Old Chat', 'gpt-4', '', 1, 1);
    d.prepare('INSERT INTO messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('m1', 's1', 'user', 'hello', 1);
    d.pragma('user_version = 0');

    db.initSchema(d);

    expect(userVersion(d)).toBe(4);
    expect(tableNames(d)).toContain('mcp_servers');
    const sessions = d.prepare('SELECT id, name FROM sessions').all() as Array<{ id: string; name: string }>;
    expect(sessions).toEqual([{ id: 's1', name: 'Old Chat' }]);
    const messages = d.prepare('SELECT id, content, model FROM messages').all() as Array<{ id: string; content: string; model: null }>;
    expect(messages).toEqual([{ id: 'm1', content: 'hello', model: null }]);
    d.close();
  });

  it('v1 DB migrates to v4 with mcp_servers', () => {
    const file = path.join(tmpDir, 'legacy1.db');
    const d = seedVersioned(file, 1, 'v1');
    d.prepare('INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('s1', 'V1 Chat', 'gpt-4', '', 1, 1);

    db.initSchema(d);

    expect(userVersion(d)).toBe(4);
    expect(tableNames(d)).toContain('mcp_servers');
    expect((d.prepare('SELECT name FROM sessions').all() as Array<{ name: string }>)[0].name).toBe('V1 Chat');
    d.close();
  });

  it('v2 DB migrates to v4 with mcp_servers', () => {
    const file = path.join(tmpDir, 'legacy2.db');
    const d = seedVersioned(file, 2, 'v2');
    d.prepare('INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('s1', 'V2 Chat', 'gpt-4', '', 1, 1);
    d.prepare('INSERT INTO messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('m1', 's1', 'user', 'hi', 1);

    db.initSchema(d);

    expect(userVersion(d)).toBe(4);
    expect(tableNames(d)).toContain('mcp_servers');
    // v2→v3 added the model column
    const cols = (d.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('model');
    d.close();
  });

  it('v3 DB migrates to v4 with mcp_servers', () => {
    const file = path.join(tmpDir, 'legacy3.db');
    const d = seedVersioned(file, 3, 'v3');
    d.prepare('INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('s1', 'V3 Chat', 'gpt-4', '', 1, 1);
    d.prepare('INSERT INTO messages (id, session_id, role, content, model, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('m1', 's1', 'assistant', 'hi', 'gpt-4', 1);

    db.initSchema(d);

    expect(userVersion(d)).toBe(4);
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
    expect(userVersion(d)).toBe(4);
    expect(tableNames(d)).toContain('mcp_servers');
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
