import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { NewMcpServerInput } from '../types.js';
import { resetFtsBrokenForTests } from './ftsSearch.js';
import { MAX_ACTIVE_CATEGORY_FILTERS } from '@lrdchat/constants';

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

  it('stdio env round-trips through storage', () => {
    const server = db.addMcpServer(stdioInput({ env: { FOO: 'bar' } }));
    const loaded = db.getMcpServer(server.id);
    expect(loaded?.env).toEqual({ FOO: 'bar' });
  });

  it('http apiKey round-trips through storage', () => {
    const server = db.addMcpServer({ name: 'Web', type: 'http', url: 'https://x', apiKey: 'sk-1', enabled: true });
    const loaded = db.getMcpServer(server.id);
    expect(loaded?.apiKey).toBe('sk-1');
  });

  it('addMcpServer without env/apiKey loads both as undefined (legacy shape)', () => {
    const server = db.addMcpServer(stdioInput());
    const loaded = db.getMcpServer(server.id);
    expect(loaded?.env).toBeUndefined();
    expect(loaded?.apiKey).toBeUndefined();
  });

  it('updateMcpServer sets env on an existing stdio row', () => {
    const created = db.addMcpServer(stdioInput());
    const updated = db.updateMcpServer(created.id, stdioInput({ env: { A: '1' } }));
    expect(updated?.env).toEqual({ A: '1' });
    const loaded = db.getMcpServer(created.id);
    expect(loaded?.env).toEqual({ A: '1' });
  });

  it('updateMcpServer sets apiKey on an existing http row', () => {
    const created = db.addMcpServer({ name: 'Web', type: 'http', url: 'https://x', enabled: true });
    const updated = db.updateMcpServer(created.id, { name: 'Web', type: 'http', url: 'https://x', apiKey: 'sk-2', enabled: true });
    expect(updated?.apiKey).toBe('sk-2');
    expect(db.getMcpServer(created.id)?.apiKey).toBe('sk-2');
  });

  it('updateMcpServer clears env when passed undefined (config_json omits it)', () => {
    const created = db.addMcpServer(stdioInput({ env: { A: '1' } }));
    db.updateMcpServer(created.id, stdioInput());
    const loaded = db.getMcpServer(created.id);
    expect(loaded?.env).toBeUndefined();
  });

  it('updateMcpServer clears apiKey when passed undefined', () => {
    const created = db.addMcpServer({ name: 'Web', type: 'http', url: 'https://x', apiKey: 'sk-1', enabled: true });
    db.updateMcpServer(created.id, { name: 'Web', type: 'http', url: 'https://x', enabled: true });
    expect(db.getMcpServer(created.id)?.apiKey).toBeUndefined();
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

  it('timeout round-trips through storage; absent stays undefined', () => {
    const withTimeout = db.addMcpServer(stdioInput({ timeout: 5000 }));
    expect(db.getMcpServer(withTimeout.id)?.timeout).toBe(5000);

    const withoutTimeout = db.addMcpServer(stdioInput());
    expect(db.getMcpServer(withoutTimeout.id)?.timeout).toBeUndefined();
  });

  it('updateMcpServer changes the timeout, including clearing it back to undefined', () => {
    const created = db.addMcpServer(stdioInput({ timeout: 5000 }));
    const updated = db.updateMcpServer(created.id, stdioInput({ timeout: 9000 }));
    expect(updated?.timeout).toBe(9000);
    const cleared = db.updateMcpServer(created.id, stdioInput());
    expect(cleared?.timeout).toBeUndefined();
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
        enabled: false,
      });
      expect(updated).not.toBeNull();
      expect(updated?.name).toBe('Renamed');
      expect(updated?.command).toBe('node new.js');
      expect(updated?.args).toEqual(['b.js', '--x']);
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

describe('sessions — sort_order', () => {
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

describe('forkSession', () => {
  // Seeds session 's' with [user, assistant(tool_calls), user, assistant] —
  // rowids 1..4 — plus an attachment on message 2, so every copy path
  // (message fields, FTS, attachments) has something to exercise.
  const seed = () => {
    db.createSession({ id: 's', name: 'Original', model: 'gpt-4', systemPrompt: 'be terse' });
    const m1 = db.addMessage({ id: 'm1', sessionId: 's', role: 'user', content: 'hi' });
    const m2 = db.addMessage({
      id: 'm2', sessionId: 's', role: 'assistant', content: 'hello', model: 'gpt-4',
      toolCalls: [{ callId: 'c1', toolName: 'search', serverName: 'srv', status: 'done', result: 'ok' }],
    });
    const m3 = db.addMessage({ id: 'm3', sessionId: 's', role: 'user', content: 'more' });
    const m4 = db.addMessage({ id: 'm4', sessionId: 's', role: 'assistant', content: 'more back', model: 'gpt-4' });
    // Pin m2's created_at to a fixed past value so a fork that wrongly
    // re-stamped "now" would be caught (rather than a flaky near-now match).
    const pastCreatedAt = 1_000_000_000_000;
    db.getDb().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(pastCreatedAt, 'm2');
    db.addAttachment({ id: 'a1', messageId: 'm2', filename: 'note.txt', mimeType: 'text/plain', data: new Uint8Array([1, 2, 3]) });
    db.getDb().prepare("UPDATE attachments SET extracted_text = ?, extracted_by = ? WHERE id = 'a1'").run('extracted!', 'tika');
    return { m1, m2, m3, m4, pastCreatedAt };
  };

  const ftsMessageIds = (sessionId: string): string[] =>
    (db.getDb().prepare('SELECT message_id FROM messages_fts WHERE session_id = ?').all(sessionId) as Array<{ message_id: string }>).map((r) => r.message_id);

  it('prefix mode copies start..anchor inclusive, nothing after (new ids, original content/order)', () => {
    seed();
    const forked = db.forkSession({ sourceSessionId: 's', anchorMessageId: 'm2', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    const copied = db.getMessages(forked.id);
    expect(copied.map((m) => m.content)).toEqual(['hi', 'hello']);
    expect(copied.map((m) => m.role)).toEqual(['user', 'assistant']);
    // New ids — a copy must never reuse the source message's id.
    expect(copied.map((m) => m.id)).not.toContain('m1');
    expect(copied.map((m) => m.id)).not.toContain('m2');
  });

  it('suffix mode copies anchor..end inclusive, nothing before (new ids, original content/order)', () => {
    seed();
    const forked = db.forkSession({ sourceSessionId: 's', anchorMessageId: 'm3', mode: 'suffix', newSessionId: 'f2', newName: 'Original (split)' });
    const copied = db.getMessages(forked.id);
    expect(copied.map((m) => m.content)).toEqual(['more', 'more back']);
    expect(copied.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(copied.map((m) => m.id)).not.toContain('m3');
    expect(copied.map((m) => m.id)).not.toContain('m4');
  });

  it('leaves the original session and its messages untouched (copy, not move)', () => {
    seed();
    db.forkSession({ sourceSessionId: 's', anchorMessageId: 'm2', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    expect(db.getMessages('s').map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4']);
  });

  it('preserves original created_at, model and tool_calls on the copy (not Date.now())', () => {
    const { pastCreatedAt } = seed();
    const forked = db.forkSession({ sourceSessionId: 's', anchorMessageId: 'm2', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    const copy = db.getMessages(forked.id).find((m) => m.role === 'assistant');
    expect(copy?.createdAt).toBe(pastCreatedAt);
    expect(copy?.model).toBe('gpt-4');
    expect(copy?.toolCalls).toEqual([{ callId: 'c1', toolName: 'search', serverName: 'srv', status: 'done', result: 'ok' }]);
  });

  it('mirrors messages_fts for copied user/assistant rows, keyed on the new message id', () => {
    seed();
    const forked = db.forkSession({ sourceSessionId: 's', anchorMessageId: 'm2', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    const copiedIds = db.getMessages(forked.id).map((m) => m.id);
    const ftsIds = ftsMessageIds(forked.id);
    expect(ftsIds.sort()).toEqual([...copiedIds].sort());
    expect(ftsIds).not.toContain('m1');
    expect(ftsIds).not.toContain('m2');
  });

  it('excludes system rows from the messages_fts mirror', () => {
    seed();
    db.addMessage({ id: 'msys', sessionId: 's', role: 'system', content: '⏹ Generation stopped' });
    const forked = db.forkSession({ sourceSessionId: 's', anchorMessageId: 'msys', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    const copiedSystem = db.getMessages(forked.id).find((m) => m.role === 'system');
    if (!copiedSystem) throw new Error('expected a copied system message');
    expect(ftsMessageIds(forked.id)).not.toContain(copiedSystem.id);
  });

  it('copies attachments with new ids, all columns, re-keyed to the new message id, leaving the original untouched', () => {
    seed();
    const forked = db.forkSession({ sourceSessionId: 's', anchorMessageId: 'm2', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    const copiedMessage = db.getMessages(forked.id).find((m) => m.role === 'assistant');
    if (!copiedMessage) throw new Error('expected a copied assistant message');
    expect(copiedMessage.attachments).toHaveLength(1);
    const copiedAttachment = copiedMessage.attachments?.[0];
    if (!copiedAttachment) throw new Error('expected a copied attachment');
    expect(copiedAttachment.id).not.toBe('a1');
    expect(copiedAttachment.filename).toBe('note.txt');
    expect(copiedAttachment.mimeType).toBe('text/plain');
    expect(copiedAttachment.size).toBe(3);
    const raw = db.getDb().prepare('SELECT extracted_text, extracted_by, message_id FROM attachments WHERE id = ?').get(copiedAttachment.id) as { extracted_text: string; extracted_by: string; message_id: string };
    expect(raw.extracted_text).toBe('extracted!');
    expect(raw.extracted_by).toBe('tika');
    expect(raw.message_id).toBe(copiedMessage.id);
    // Original untouched.
    const original = db.getMessages('s').find((m) => m.id === 'm2');
    if (!original) throw new Error('expected the original message to still exist');
    expect(original.attachments).toHaveLength(1);
    expect(original.attachments?.[0].id).toBe('a1');
  });

  it('new session copies source model/systemPrompt, stays top-level, and lands at the top of sort_order', () => {
    seed();
    db.createSession({ id: 'other', name: 'Other', model: 'gpt-3.5', systemPrompt: '' }); // pushes sort_order lower
    const forked = db.forkSession({ sourceSessionId: 's', anchorMessageId: 'm2', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    expect(forked.model).toBe('gpt-4');
    expect(forked.systemPrompt).toBe('be terse');
    expect(forked.categoryId).toBeNull();
    expect(db.getAllSessions()[0].id).toBe(forked.id);
  });

  it('throws on an anchor message that does not belong to the given session, writing nothing', () => {
    seed();
    db.createSession({ id: 'other', name: 'Other', model: 'gpt-4', systemPrompt: '' });
    const om = db.addMessage({ id: 'om1', sessionId: 'other', role: 'user', content: 'hi' });
    const sessionsBefore = db.getAllSessions().length;

    expect(() =>
      db.forkSession({ sourceSessionId: 's', anchorMessageId: om.id, mode: 'prefix', newSessionId: 'f1', newName: 'x' })
    ).toThrow(/anchor message/);

    expect(db.getAllSessions().length).toBe(sessionsBefore);
    expect(db.getMessages('s').length).toBe(4);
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

  it("setSessionCategory(..., 'start') places the session FIRST in the destination list (sort_order = MIN - 1)", () => {
    const s1 = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = db.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const mover = db.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');
    db.setSessionCategory(s1.id, cat.id, 'start');
    db.setSessionCategory(s2.id, cat.id, 'start');

    const updated = db.setSessionCategory(mover.id, cat.id, 'start');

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
    const topLevel = db.createSession({ id: 'top', name: 'Top', model: 'gpt-4', systemPrompt: '' });
    const mover = db.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Work');

    db.setSessionCategory(mover.id, cat.id, 'start');

    const raw = db.getDb().prepare('SELECT id, sort_order FROM sessions').all() as Array<{
      id: string;
      sort_order: number;
    }>;
    const byId = new Map(raw.map((r) => [r.id, r.sort_order]));
    expect(byId.get('mover')).toBeLessThan(byId.get('top') as number);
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

  it('setSessionCategory into an EMPTY category still uses the GLOBAL max (not scoped to that category)', () => {
    // Regression test: `sort_order` is one flat counter across ALL sessions
    // (same convention as createSession/reorderSessions/getAllSessions), so
    // an empty destination category must NOT reset the counter to 0 — that
    // would collide with whatever unrelated session already holds
    // sort_order 0 elsewhere. mover is the only session, so it already
    // holds sort_order 0 (see createSession); moving it must land at the
    // global MAX + 1, i.e. 1.
    const mover = db.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Empty');

    const updated = db.setSessionCategory(mover.id, cat.id);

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
    const s1 = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = db.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const catA = db.createCategory('A');
    db.setSessionCategory(s1.id, catA.id);
    db.setSessionCategory(s2.id, catA.id);

    const catB = db.createCategory('B');
    db.setSessionCategory(s2.id, catB.id);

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

describe('setCategoryFilter', () => {
  it('persists and round-trips phrases/matchMode/active, bumping updated_at', () => {
    const a = db.createCategory('Work');
    const before = Date.now();
    const updated = db.setCategoryFilter(a.id, { phrases: ['react', ' JSX '], matchMode: 'all', active: true });
    expect(updated).toMatchObject({ filter: { phrases: ['react', 'JSX'], matchMode: 'all', active: true } });
    expect(updated?.updatedAt).toBeGreaterThanOrEqual(before);
    expect(db.getCategory(a.id)?.filter).toEqual({ phrases: ['react', 'JSX'], matchMode: 'all', active: true });
  });

  it('trims and drops empty phrases', () => {
    const a = db.createCategory('Work');
    const updated = db.setCategoryFilter(a.id, { phrases: ['  ', 'x', ''], matchMode: 'any', active: false });
    expect(updated?.filter.phrases).toEqual(['x']);
  });

  it('unknown category id throws', () => {
    expect(() => db.setCategoryFilter('ghost', { phrases: [], matchMode: 'any', active: false })).toThrow(
      "setCategoryFilter: unknown category id 'ghost'",
    );
  });

  it('invalid matchMode throws', () => {
    const a = db.createCategory('Work');
    expect(() =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      db.setCategoryFilter(a.id, { phrases: [], matchMode: 'bogus' as any, active: false }),
    ).toThrow("setCategoryFilter: invalid matchMode 'bogus'");
  });

  it('rejects activating past MAX_ACTIVE_CATEGORY_FILTERS, leaving the row untouched', () => {
    for (let i = 0; i < MAX_ACTIVE_CATEGORY_FILTERS; i++) {
      const c = db.createCategory(`Cat ${i}`);
      db.setCategoryFilter(c.id, { phrases: ['x'], matchMode: 'any', active: true });
    }
    const extra = db.createCategory('One too many');
    expect(() => db.setCategoryFilter(extra.id, { phrases: ['y'], matchMode: 'any', active: true })).toThrow(
      `setCategoryFilter: maximum of ${MAX_ACTIVE_CATEGORY_FILTERS} active filters already reached`,
    );
    expect(db.getCategory(extra.id)?.filter.active).toBe(false);
  });

  it('re-saving an already-active category does not count itself against the cap', () => {
    for (let i = 0; i < MAX_ACTIVE_CATEGORY_FILTERS; i++) {
      const c = db.createCategory(`Cat ${i}`);
      db.setCategoryFilter(c.id, { phrases: ['x'], matchMode: 'any', active: true });
    }
    const all = db.getAllCategories();
    // Re-activating (e.g. editing keywords) an already-active category must
    // not be blocked by its own row counting toward the cap.
    expect(() =>
      db.setCategoryFilter(all[0].id, { phrases: ['x', 'y'], matchMode: 'any', active: true }),
    ).not.toThrow();
  });
});

describe('autoAssignCategoryForSession', () => {
  it('returns null and writes nothing when no category has an active filter', () => {
    const s = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    db.createCategory('Work'); // filter never set — inactive by default
    expect(db.autoAssignCategoryForSession(s.id)).toBeNull();
    expect(db.getSession(s.id)?.categoryId).toBeNull();
  });

  it('returns null and does not override an already-categorized session', () => {
    const s = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const manual = db.createCategory('Manual');
    db.setSessionCategory(s.id, manual.id);
    const auto = db.createCategory('Auto');
    db.setCategoryFilter(auto.id, { phrases: ['hello'], matchMode: 'any', active: true });
    db.addMessage({ id: 'm1', sessionId: s.id, role: 'user', content: 'hello there' });

    expect(db.autoAssignCategoryForSession(s.id)).toBeNull();
    expect(db.getSession(s.id)?.categoryId).toBe(manual.id);
  });

  it('assigns a session matching a single active filter', () => {
    const s = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('React');
    db.setCategoryFilter(cat.id, { phrases: ['react'], matchMode: 'any', active: true });
    db.addMessage({ id: 'm1', sessionId: s.id, role: 'user', content: 'tell me about react hooks' });

    const assigned = db.autoAssignCategoryForSession(s.id);

    expect(assigned).toBe(cat.id);
    expect(db.getSession(s.id)?.categoryId).toBe(cat.id);
  });

  it('places the auto-assigned session FIRST in the category, ahead of an existing member', () => {
    const existing = db.createSession({ id: 'existing', name: 'Existing', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('React');
    db.setSessionCategory(existing.id, cat.id);
    db.setCategoryFilter(cat.id, { phrases: ['react'], matchMode: 'any', active: true });

    const s = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm1', sessionId: s.id, role: 'user', content: 'react hooks' });
    db.autoAssignCategoryForSession(s.id);

    const raw = db
      .getDb()
      .prepare('SELECT id FROM sessions WHERE category_id = ? ORDER BY sort_order ASC')
      .all(cat.id) as Array<{ id: string }>;
    expect(raw.map((r) => r.id)).toEqual(['s1', 'existing']);
  });

  it('picks the sort_order-first category when multiple active filters match', () => {
    const s = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const first = db.createCategory('First');
    const second = db.createCategory('Second');
    db.setCategoryFilter(first.id, { phrases: ['hello'], matchMode: 'any', active: true });
    db.setCategoryFilter(second.id, { phrases: ['hello'], matchMode: 'any', active: true });
    db.addMessage({ id: 'm1', sessionId: s.id, role: 'user', content: 'hello world' });

    expect(db.autoAssignCategoryForSession(s.id)).toBe(first.id);
  });

  it("respects matchMode 'all' — no assignment when only some phrases match", () => {
    const s = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const cat = db.createCategory('Both');
    db.setCategoryFilter(cat.id, { phrases: ['react', 'typescript'], matchMode: 'all', active: true });
    db.addMessage({ id: 'm1', sessionId: s.id, role: 'user', content: 'i love react' });

    expect(db.autoAssignCategoryForSession(s.id)).toBeNull();
    expect(db.getSession(s.id)?.categoryId).toBeNull();
  });
});

describe('applyCategoryFilterToExisting', () => {
  it('only assigns currently-unassigned sessions matching the filter; leaves others untouched', () => {
    const cat = db.createCategory('React');
    db.setCategoryFilter(cat.id, { phrases: ['react'], matchMode: 'any', active: true });
    const other = db.createCategory('Other');

    const matching = db.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm1', sessionId: matching.id, role: 'user', content: 'react is great' });

    const nonMatching = db.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm2', sessionId: nonMatching.id, role: 'user', content: 'vue is great' });

    const alreadyCategorized = db.createSession({ id: 's3', name: 'S3', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm3', sessionId: alreadyCategorized.id, role: 'user', content: 'react is great' });
    db.setSessionCategory(alreadyCategorized.id, other.id);

    const result = db.applyCategoryFilterToExisting(cat.id);

    expect(result).toEqual({ checked: 2, assigned: 1 }); // only the two unassigned sessions are checked
    expect(db.getSession(matching.id)?.categoryId).toBe(cat.id);
    expect(db.getSession(nonMatching.id)?.categoryId).toBeNull();
    expect(db.getSession(alreadyCategorized.id)?.categoryId).toBe(other.id); // untouched
  });

  it('assigns matches at the FRONT of the category, most-recently-active first', () => {
    const cat = db.createCategory('React');
    db.setCategoryFilter(cat.id, { phrases: ['react'], matchMode: 'any', active: true });

    const older = db.createSession({ id: 'older', name: 'Older', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm-older', sessionId: older.id, role: 'user', content: 'react is great' });
    const newer = db.createSession({ id: 'newer', name: 'Newer', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm-newer', sessionId: newer.id, role: 'user', content: 'react is great too' });

    // Force a deterministic activity gap (see the ordering test below for
    // why this can't rely on wall-clock speed).
    const raw = db.getDb();
    raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(1000, 'm-older');
    raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(2000, 'm-newer');

    db.applyCategoryFilterToExisting(cat.id);

    const order = db
      .getDb()
      .prepare('SELECT id FROM sessions WHERE category_id = ? ORDER BY sort_order ASC')
      .all(cat.id) as Array<{ id: string }>;
    // Most recently active lands first — not just "assigned", but ordered.
    expect(order.map((r) => r.id)).toEqual(['newer', 'older']);
  });

  it('limit selects the N LEAST-recently-ACTIVE remaining unassigned sessions, not by sessions.updated_at', () => {
    // Repeated limited calls (used by the renderer to show progress) must
    // process oldest-activity-first so that later, more-recent batches keep
    // landing further toward the front — see the composition test below.
    const cat = db.createCategory('React');
    db.setCategoryFilter(cat.id, { phrases: ['react'], matchMode: 'any', active: true });

    // "stale": its only message is old, but it was renamed recently (bumps
    // sessions.updated_at without adding real activity).
    const stale = db.createSession({ id: 'stale', name: 'Stale', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm-stale', sessionId: stale.id, role: 'user', content: 'react long ago' });
    db.renameSession(stale.id, 'Stale renamed');

    // "active": never renamed, but its message is recent — must NOT be
    // picked by a limit of 1 (it's the more-recent one, saved for a later batch).
    const active = db.createSession({ id: 'active', name: 'Active', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm-active', sessionId: active.id, role: 'user', content: 'react just now' });

    // Force a deterministic activity gap regardless of wall-clock speed, and
    // push stale's updated_at WAY past active's message time — proving the
    // ordering below cannot be reading sessions.updated_at.
    const raw = db.getDb();
    raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(1000, 'm-stale');
    raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(2000, 'm-active');
    raw.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(9_999_999, stale.id);

    const result = db.applyCategoryFilterToExisting(cat.id, 1);

    expect(result.checked).toBe(1);
    expect(db.getSession(stale.id)?.categoryId).toBe(cat.id);
    expect(db.getSession(active.id)?.categoryId).toBeNull();
  });

  it('repeated limited calls compose into the same final categorization and ordering as one unlimited call', () => {
    // Each scenario runs against its own fresh DB (via setDbPathForTests) so
    // the "chunked" and "unlimited" runs never share an unassigned-session
    // pool — both filters would otherwise race over the same rows.
    const setupSessions = () => {
      const cat = db.createCategory('React');
      db.setCategoryFilter(cat.id, { phrases: ['react'], matchMode: 'any', active: true });
      const raw = db.getDb();
      const make = (id: string, activityMs: number) => {
        db.createSession({ id, name: id, model: 'gpt-4', systemPrompt: '' });
        db.addMessage({ id: `m-${id}`, sessionId: id, role: 'user', content: 'react is great' });
        raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(activityMs, `m-${id}`);
      };
      // Four sessions, oldest to newest activity.
      make('a', 1000);
      make('b', 1001);
      make('c', 2000);
      make('d', 2001);
      return cat;
    };
    const orderOf = (catId: string) =>
      (db.getDb().prepare('SELECT id FROM sessions WHERE category_id = ? ORDER BY sort_order ASC').all(catId) as Array<{ id: string }>).map(
        (r) => r.id,
      );

    const chunked = setupSessions();
    let checked = 0;
    do {
      checked = db.applyCategoryFilterToExisting(chunked.id, 1).checked;
    } while (checked > 0);
    const chunkedOrder = orderOf(chunked.id);

    db.closeDb();
    dbFile = path.join(tmpDir, 'test2.db');
    db.setDbPathForTests(dbFile);
    const unlimited = setupSessions();
    db.applyCategoryFilterToExisting(unlimited.id);
    const unlimitedOrder = orderOf(unlimited.id);

    expect(chunkedOrder).toEqual(unlimitedOrder);
    expect(chunkedOrder).toEqual(['d', 'c', 'b', 'a']);
  });

  it('throws when the filter is not active; unknown category id throws', () => {
    const cat = db.createCategory('React');
    db.setCategoryFilter(cat.id, { phrases: ['react'], matchMode: 'any', active: false });
    expect(() => db.applyCategoryFilterToExisting(cat.id)).toThrow(
      `applyCategoryFilterToExisting: category '${cat.id}' filter is not active`,
    );
    expect(() => db.applyCategoryFilterToExisting('ghost')).toThrow(
      "applyCategoryFilterToExisting: unknown category id 'ghost'",
    );
  });

  it('an active filter with no phrases is a no-op', () => {
    const cat = db.createCategory('Empty');
    db.setCategoryFilter(cat.id, { phrases: [], matchMode: 'any', active: true });
    expect(db.applyCategoryFilterToExisting(cat.id)).toEqual({ checked: 0, assigned: 0 });
  });
});

describe('messages — tool_calls round-trip', () => {
  it('addMessage persists toolCalls, getMessages parses them back', () => {
    const session = db.createSession({ id: 's-tools', name: 'S', model: 'gpt-4', systemPrompt: '' });
    const toolCalls = [
      { callId: 'call_1', toolName: 'echo_server__echo', serverName: 'Echo Server', status: 'done' as const, result: '42' },
      { callId: 'call_2', toolName: 'echo_server__fail', serverName: 'Echo Server', status: 'error' as const, error: 'boom' },
    ];
    db.addMessage({ id: 'm1', sessionId: session.id, role: 'assistant', content: 'here you go', toolCalls });

    const messages = db.getMessages(session.id);
    expect(messages).toHaveLength(1);
    expect(messages[0].toolCalls).toEqual(toolCalls);
  });

  it('a message with no toolCalls round-trips with the field absent', () => {
    const session = db.createSession({ id: 's-no-tools', name: 'S', model: 'gpt-4', systemPrompt: '' });
    db.addMessage({ id: 'm1', sessionId: session.id, role: 'assistant', content: 'plain answer' });

    const messages = db.getMessages(session.id);
    expect(messages[0].toolCalls).toBeUndefined();
  });

  it('an assistant row can carry tool_calls with empty content (DB layer round-trips whatever status it is given — callers, e.g. finalizeTurn, decide what a settled "calling" status means)', () => {
    const session = db.createSession({ id: 's-tools-only', name: 'S', model: 'gpt-4', systemPrompt: '' });
    const toolCalls = [
      { callId: 'call_1', toolName: 'echo_server__echo', serverName: 'Echo Server', status: 'calling' as const },
    ];
    db.addMessage({ id: 'm1', sessionId: session.id, role: 'assistant', content: '', toolCalls });

    const messages = db.getMessages(session.id);
    expect(messages[0].content).toBe('');
    expect(messages[0].toolCalls).toEqual(toolCalls);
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
