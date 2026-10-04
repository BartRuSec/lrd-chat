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
 * Same `better-sqlite3` → `node:sqlite` shim as `db.test.ts` — duplicated
 * per this repo's existing convention (`vi.mock`/`vi.hoisted` are hoisted
 * per test file by Vitest, so a shared helper module wouldn't work here).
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

import * as db from '../db/db.js';
import * as mcpData from './mcp.data.js';

let tmpDir: string;
let dbFile: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-mcp-data-test-'));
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
    const server = mcpData.addMcpServer(stdioInput());
    const after = Date.now();
    expect(server.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(server.createdAt).toBeGreaterThanOrEqual(before);
    expect(server.createdAt).toBeLessThanOrEqual(after);
    expect(server.updatedAt).toBe(server.createdAt);
    expect(mcpData.getMcpServer(server.id)).toEqual(server);
  });

  it('addMcpServer with maxToolCalls: 0 round-trips as 0 (falsy value must not collapse to the default)', () => {
    const server = mcpData.addMcpServer(stdioInput({ maxToolCalls: 0 }));
    expect(server.maxToolCalls).toBe(0);
    expect(mcpData.getMcpServer(server.id)?.maxToolCalls).toBe(0);
  });

  it('addMcpServer with maxToolCalls: 10000 round-trips as 10000 (no upper bound)', () => {
    const server = mcpData.addMcpServer(stdioInput({ maxToolCalls: 10000 }));
    expect(server.maxToolCalls).toBe(10000);
    expect(mcpData.getMcpServer(server.id)?.maxToolCalls).toBe(10000);
  });

  it('addMcpServer with the field absent stores and loads 8 (default)', () => {
    const server = mcpData.addMcpServer(stdioInput());
    expect(server.maxToolCalls).toBe(8);
    expect(mcpData.getMcpServer(server.id)?.maxToolCalls).toBe(8);
  });

  it('updateMcpServer changes maxToolCalls 8 → 0 → 42 across two updates', () => {
    const created = mcpData.addMcpServer(stdioInput());
    expect(created.maxToolCalls).toBe(8);
    const toZero = mcpData.updateMcpServer(created.id, stdioInput({ maxToolCalls: 0 }));
    expect(toZero?.maxToolCalls).toBe(0);
    const to42 = mcpData.updateMcpServer(created.id, stdioInput({ maxToolCalls: 42 }));
    expect(to42?.maxToolCalls).toBe(42);
    expect(mcpData.getMcpServer(created.id)?.maxToolCalls).toBe(42);
  });

  it('stdio: args round-trip through JSON storage', () => {
    const server = mcpData.addMcpServer(stdioInput({ args: ['a.js', '--flag'] }));
    const loaded = mcpData.getMcpServer(server.id);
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
    const server = mcpData.addMcpServer(input);
    const loaded = mcpData.getMcpServer(server.id);
    expect(loaded?.url).toBe('https://mcp.example.com/sse');
    expect(loaded?.headers).toEqual({ Authorization: 'Bearer tok' });
    expect(loaded?.enabled).toBe(false);
  });

  it('stdio env round-trips through storage', () => {
    const server = mcpData.addMcpServer(stdioInput({ env: { FOO: 'bar' } }));
    const loaded = mcpData.getMcpServer(server.id);
    expect(loaded?.env).toEqual({ FOO: 'bar' });
  });

  it('http apiKey round-trips through storage', () => {
    const server = mcpData.addMcpServer({ name: 'Web', type: 'http', url: 'https://x', apiKey: 'sk-1', enabled: true });
    const loaded = mcpData.getMcpServer(server.id);
    expect(loaded?.apiKey).toBe('sk-1');
  });

  it('addMcpServer without env/apiKey loads both as undefined (legacy shape)', () => {
    const server = mcpData.addMcpServer(stdioInput());
    const loaded = mcpData.getMcpServer(server.id);
    expect(loaded?.env).toBeUndefined();
    expect(loaded?.apiKey).toBeUndefined();
  });

  it('updateMcpServer sets env on an existing stdio row', () => {
    const created = mcpData.addMcpServer(stdioInput());
    const updated = mcpData.updateMcpServer(created.id, stdioInput({ env: { A: '1' } }));
    expect(updated?.env).toEqual({ A: '1' });
    const loaded = mcpData.getMcpServer(created.id);
    expect(loaded?.env).toEqual({ A: '1' });
  });

  it('updateMcpServer sets apiKey on an existing http row', () => {
    const created = mcpData.addMcpServer({ name: 'Web', type: 'http', url: 'https://x', enabled: true });
    const updated = mcpData.updateMcpServer(created.id, { name: 'Web', type: 'http', url: 'https://x', apiKey: 'sk-2', enabled: true });
    expect(updated?.apiKey).toBe('sk-2');
    expect(mcpData.getMcpServer(created.id)?.apiKey).toBe('sk-2');
  });

  it('updateMcpServer clears env when passed undefined (config_json omits it)', () => {
    const created = mcpData.addMcpServer(stdioInput({ env: { A: '1' } }));
    mcpData.updateMcpServer(created.id, stdioInput());
    const loaded = mcpData.getMcpServer(created.id);
    expect(loaded?.env).toBeUndefined();
  });

  it('updateMcpServer clears apiKey when passed undefined', () => {
    const created = mcpData.addMcpServer({ name: 'Web', type: 'http', url: 'https://x', apiKey: 'sk-1', enabled: true });
    mcpData.updateMcpServer(created.id, { name: 'Web', type: 'http', url: 'https://x', enabled: true });
    expect(mcpData.getMcpServer(created.id)?.apiKey).toBeUndefined();
  });

  it('omitted args/headers load as undefined', () => {
    const server = mcpData.addMcpServer(stdioInput());
    const loaded = mcpData.getMcpServer(server.id);
    expect(loaded?.args).toBeUndefined();
    expect(loaded?.headers).toBeUndefined();
  });

  it('getAllMcpServers returns all rows in insertion order', () => {
    const a = mcpData.addMcpServer(stdioInput({ name: 'A' }));
    const b = mcpData.addMcpServer(stdioInput({ name: 'B' }));
    const c = mcpData.addMcpServer(stdioInput({ name: 'C' }));
    expect(mcpData.getAllMcpServers().map((s) => s.name)).toEqual(['A', 'B', 'C']);
    expect(mcpData.getAllMcpServers().map((s) => s.id)).toEqual([a.id, b.id, c.id]);
  });

  it('getMcpServer returns null for unknown ids', () => {
    expect(mcpData.getMcpServer('ghost')).toBeNull();
  });

  it('deleteMcpServer removes the row', () => {
    const server = mcpData.addMcpServer(stdioInput());
    mcpData.deleteMcpServer(server.id);
    expect(mcpData.getMcpServer(server.id)).toBeNull();
    expect(mcpData.getAllMcpServers()).toHaveLength(0);
  });

  it('setMcpServerEnabled updates the enabled column', () => {
    const server = mcpData.addMcpServer(stdioInput());
    mcpData.setMcpServerEnabled(server.id, false);
    expect(mcpData.getMcpServer(server.id)?.enabled).toBe(false);
    mcpData.setMcpServerEnabled(server.id, true);
    expect(mcpData.getMcpServer(server.id)?.enabled).toBe(true);
  });

  it('timeout round-trips through storage; absent stays undefined', () => {
    const withTimeout = mcpData.addMcpServer(stdioInput({ timeout: 5000 }));
    expect(mcpData.getMcpServer(withTimeout.id)?.timeout).toBe(5000);

    const withoutTimeout = mcpData.addMcpServer(stdioInput());
    expect(mcpData.getMcpServer(withoutTimeout.id)?.timeout).toBeUndefined();
  });

  it('updateMcpServer changes the timeout, including clearing it back to undefined', () => {
    const created = mcpData.addMcpServer(stdioInput({ timeout: 5000 }));
    const updated = mcpData.updateMcpServer(created.id, stdioInput({ timeout: 9000 }));
    expect(updated?.timeout).toBe(9000);
    const cleared = mcpData.updateMcpServer(created.id, stdioInput());
    expect(cleared?.timeout).toBeUndefined();
  });

  it('updateMcpServer updates all fields, bumps updatedAt, preserves createdAt', () => {
    const created = mcpData.addMcpServer(stdioInput({ args: ['a.js'] }));
    const createdAt = created.createdAt;
    const clock = Date.now() + 5000;
    const spy = vi.spyOn(Date, 'now').mockReturnValue(clock);
    try {
      const updated = mcpData.updateMcpServer(created.id, {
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
      expect(mcpData.getMcpServer(created.id)).toEqual(updated);
    } finally {
      spy.mockRestore();
    }
  });

  it('updateMcpServer type switch stdio→http nulls command/args and sets url', () => {
    const created = mcpData.addMcpServer(stdioInput({ command: 'node x.js', args: ['a'] }));
    const updated = mcpData.updateMcpServer(created.id, {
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
    const created = mcpData.addMcpServer(stdioInput());
    expect(mcpData.updateMcpServer('ghost', stdioInput({ name: 'Nope' }))).toBeNull();
    expect(mcpData.getMcpServer(created.id)).toEqual(created);
    expect(mcpData.getAllMcpServers()).toHaveLength(1);
  });

  it('getAllMcpServers reflects an update', () => {
    const created = mcpData.addMcpServer(stdioInput({ name: 'A' }));
    mcpData.updateMcpServer(created.id, { ...stdioInput(), name: 'A2' });
    expect(mcpData.getAllMcpServers().map((srv) => srv.name)).toEqual(['A2']);
  });
});
