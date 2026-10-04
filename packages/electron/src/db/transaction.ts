import type Database from 'better-sqlite3';

/**
 * Explicit `BEGIN`/`COMMIT`/`ROLLBACK` rather than `db.transaction()`: the
 * `node:sqlite`-backed shim used across this package's tests has no
 * `.transaction()` method, only `exec`/`prepare`/`close`.
 *
 * Exactly one function in any call chain should call `withTransaction` —
 * everything it calls must be transaction-naive (no `BEGIN`/`COMMIT` of its
 * own), since neither real SQLite nor the test shim support a nested `BEGIN`.
 */
export const withTransaction = <T>(db: Database.Database, fn: () => T): T => {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
};
