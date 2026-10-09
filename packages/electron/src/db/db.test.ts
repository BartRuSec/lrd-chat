import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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

const tableNames = (d: InstanceType<typeof Database>): string[] =>
  (d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>)
    .map((row) => row.name)
    .sort();

const userVersion = (d: InstanceType<typeof Database>): number =>
  d.pragma('user_version', { simple: true }) as number;

describe('initSchema — fresh install', () => {
  it('creates the current base schema including the extraction cache, messages_fts and categories — without mcp_servers (moved to the settings store in 0007)', () => {
    const file = path.join(tmpDir, 'fresh.db');
    const d = new Database(file);
    db.initSchema(d);
    expect(userVersion(d)).toBe(BASE_VERSION);
    expect(tableNames(d)).not.toContain('mcp_servers');
    // The FTS5 shadow table is a virtual table, but it still appears in
    // sqlite_master with type = 'table' — the existing helper sees it.
    expect(tableNames(d)).toContain('messages_fts');
    expect(tableNames(d)).toContain('categories');
    const sessionCols = (d.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map((r) => r.name);
    expect(sessionCols).toContain('sort_order');
    expect(sessionCols).toContain('category_id');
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
    expect(tableNames(d)).toContain('sessions'); // the base schema landed too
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

describe('runMigrations — transactional wrapping', () => {
  it('rolls back a default (transactional) migration when up() throws mid-way — no partial schema, error propagates, version not bumped', () => {
    const file = path.join(tmpDir, 'tx-rollback.db');
    const d = new Database(file);
    db.initSchema(d);
    expect(userVersion(d)).toBe(BASE_VERSION);

    const failingMigration: Migration = {
      version: BASE_VERSION + 1,
      description: 'test-only: one DDL then throw',
      up(d2) {
        d2.exec('ALTER TABLE sessions ADD COLUMN marker_partial TEXT;'); // must roll back
        throw new Error('injected mid-up failure');
      },
    };

    expect(() => runMigrations(d, [failingMigration], BASE_VERSION)).toThrow('injected mid-up failure');

    // ROLLBACK: the partial DDL did not persist, and the version bump (which
    // runs OUTSIDE the transaction, after it commits) was never reached.
    const cols = (d.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).not.toContain('marker_partial');
    expect(userVersion(d)).toBe(BASE_VERSION);
    d.close();
  });

  it('leaves a transactional: false migration unwrapped — its internal BEGIN would conflict with a wrapper', () => {
    const file = path.join(tmpDir, 'tx-unwrapped.db');
    const d = new Database(file);
    db.initSchema(d);

    const selfManaging: Migration = {
      version: BASE_VERSION + 1,
      description: 'test-only: self-managed transaction',
      transactional: false,
      up(d2) {
        // If the runner had wrapped this in a transaction, this BEGIN would
        // throw "cannot start a transaction within a transaction". Succeeding
        // below proves the runner left it unwrapped.
        d2.exec('BEGIN');
        try {
          d2.exec('ALTER TABLE sessions ADD COLUMN self_managed TEXT;');
          d2.exec('COMMIT');
        } catch (error) {
          d2.exec('ROLLBACK');
          throw error;
        }
      },
    };

    runMigrations(d, [selfManaging], BASE_VERSION);

    expect(userVersion(d)).toBe(BASE_VERSION + 1);
    const cols = (d.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('self_managed');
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
