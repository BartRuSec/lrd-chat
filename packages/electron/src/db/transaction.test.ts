import { describe, it, expect, vi } from 'vitest';
import { withTransaction } from './transaction.js';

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

const openTestDb = () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT NOT NULL)');
  return db;
};

describe('withTransaction', () => {
  it('commits every write when fn succeeds, and returns fn\'s result', () => {
    const db = openTestDb();
    const result = withTransaction(db, () => {
      db.prepare('INSERT INTO t (value) VALUES (?)').run('a');
      db.prepare('INSERT INTO t (value) VALUES (?)').run('b');
      return 'done';
    });
    expect(result).toBe('done');
    expect(db.prepare('SELECT COUNT(*) as n FROM t').get()).toEqual({ n: 2 });
    db.close();
  });

  it('rolls back every write and rethrows when fn throws partway through', () => {
    const db = openTestDb();
    expect(() =>
      withTransaction(db, () => {
        db.prepare('INSERT INTO t (value) VALUES (?)').run('a');
        throw new Error('boom');
      })
    ).toThrow('boom');
    expect(db.prepare('SELECT COUNT(*) as n FROM t').get()).toEqual({ n: 0 });
    db.close();
  });

  it('nested calls join the outer transaction; both commit when the outer succeeds', () => {
    const db = openTestDb();
    const result = withTransaction(db, () => {
      db.prepare('INSERT INTO t (value) VALUES (?)').run('outer-1');
      const inner = withTransaction(db, () => {
        db.prepare('INSERT INTO t (value) VALUES (?)').run('inner-1');
        return 'inner-done';
      });
      expect(inner).toBe('inner-done');
      db.prepare('INSERT INTO t (value) VALUES (?)').run('outer-2');
      return 'outer-done';
    });
    expect(result).toBe('outer-done');
    expect(db.prepare('SELECT COUNT(*) as n FROM t').get()).toEqual({ n: 3 });
    db.close();
  });

  it('a caught nested failure rolls back only the nested level; the outer can still commit', () => {
    const db = openTestDb();
    withTransaction(db, () => {
      db.prepare('INSERT INTO t (value) VALUES (?)').run('outer-1');
      let innerRethrown = false;
      try {
        withTransaction(db, () => {
          db.prepare('INSERT INTO t (value) VALUES (?)').run('inner-1');
          throw new Error('inner-boom');
        });
      } catch (error) {
        innerRethrown = true;
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe('inner-boom');
      }
      expect(innerRethrown).toBe(true);
      db.prepare('INSERT INTO t (value) VALUES (?)').run('outer-2');
    });
    // The nested level's write was rolled back to its savepoint; only the
    // outer writes survived the outer COMMIT.
    const values = (
      db.prepare('SELECT value FROM t ORDER BY rowid').all() as Array<{ value: string }>
    ).map((r) => r.value);
    expect(values).toEqual(['outer-1', 'outer-2']);
    db.close();
  });

  it('a nested failure that propagates to the outer rolls back everything', () => {
    const db = openTestDb();
    expect(() =>
      withTransaction(db, () => {
        db.prepare('INSERT INTO t (value) VALUES (?)').run('outer-1');
        withTransaction(db, () => {
          db.prepare('INSERT INTO t (value) VALUES (?)').run('inner-1');
          throw new Error('inner-boom');
        });
      })
    ).toThrow('inner-boom');
    expect(db.prepare('SELECT COUNT(*) as n FROM t').get()).toEqual({ n: 0 });
    db.close();
  });

  it('supports deeper nesting and resets the depth counter between calls', () => {
    const db = openTestDb();
    withTransaction(db, () => {
      withTransaction(db, () => {
        withTransaction(db, () => {
          db.prepare('INSERT INTO t (value) VALUES (?)').run('deepest');
        });
      });
    });
    // A fresh top-level call right after must still own a plain BEGIN (depth
    // back to 0), not try to savepoint into a transaction that no longer exists.
    withTransaction(db, () => {
      db.prepare('INSERT INTO t (value) VALUES (?)').run('top-level');
    });
    expect(db.prepare('SELECT COUNT(*) as n FROM t').get()).toEqual({ n: 2 });
    db.close();
  });
});
