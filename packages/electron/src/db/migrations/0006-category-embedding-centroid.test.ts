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

/** Same `better-sqlite3` → `node:sqlite` shim as `db.test.ts` / `0005-*.test.ts`. */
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

/** v5-shape `categories` table — pre-`embedding_count`. */
const OLD_SCHEMA_SQL = `
  CREATE TABLE categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    collapsed INTEGER NOT NULL DEFAULT 0,
    description TEXT NOT NULL DEFAULT '',
    auto_classify_active INTEGER NOT NULL DEFAULT 0,
    embedding BLOB,
    embedding_model TEXT,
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
    INSERT INTO categories (id, name, sort_order, collapsed, description, auto_classify_active, embedding, embedding_model, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of rows) {
    stmt.run(
      r.id,
      r.name,
      r.sort_order ?? 0,
      r.collapsed ?? 0,
      r.description ?? '',
      r.auto_classify_active ?? 0,
      r.embedding ?? null,
      r.embedding_model ?? null,
      r.created_at ?? 1,
      r.updated_at ?? 1,
    );
  }
  raw.pragma('user_version = 5');
  raw.close();
};

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-migration-0006-test-'));
  dbFile = path.join(tmpDir, 'test.db');
});

afterEach(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('migration0006 (category embedding centroid)', () => {
  it('adds embedding_count = 0 for a category with no embedding yet', () => {
    seedOldDb([{ id: 'c1', name: 'Work', embedding: null }]);
    db.setDbPathForTests(dbFile);

    const cols = (db.getDb().prepare('PRAGMA table_info(categories)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('embedding_count');

    const row = db.getDb().prepare('SELECT embedding_count FROM categories WHERE id = ?').get('c1') as {
      embedding_count: number;
    };
    expect(row.embedding_count).toBe(0);
  });

  it('sets embedding_count = 1 for a category that already had a (bare seed) embedding', () => {
    seedOldDb([{ id: 'c1', name: 'Work', embedding: Buffer.from(new Float32Array([1, 0, 0]).buffer), embedding_model: 'm1' }]);
    db.setDbPathForTests(dbFile);

    const row = db.getDb().prepare('SELECT embedding_count FROM categories WHERE id = ?').get('c1') as {
      embedding_count: number;
    };
    expect(row.embedding_count).toBe(1);
  });

  it('leaves pre-existing name/description/embedding_model untouched', () => {
    seedOldDb([{ id: 'c1', name: 'Work', description: 'client emails', embedding_model: 'local:Xenova/multilingual-e5-small' }]);
    db.setDbPathForTests(dbFile);

    expect(categories.getCategory('c1')).toMatchObject({ id: 'c1', name: 'Work', description: 'client emails' });
  });
});
