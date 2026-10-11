import type Database from 'better-sqlite3';

/**
 * Explicit `BEGIN`/`COMMIT`/`ROLLBACK` rather than `db.transaction()`: the
 * `node:sqlite`-backed shim used across this package's tests has no
 * `.transaction()` method, only `exec`/`prepare`/`close`.
 *
 * Re-entrant: any function in a call chain may call `withTransaction` freely
 * (the old "exactly one per chain" rule is gone — nesting is safe). The
 * outermost call owns the real `BEGIN`/`COMMIT`/`ROLLBACK`; each nested call
 * nests via `SAVEPOINT f43sp_<depth>` and releases it on success, joining the
 * outer transaction. On error a nested call rolls back to its savepoint
 * (undoing only its own writes) and rethrows, so the outer caller still
 * decides whether to commit or roll back. A module-level depth counter tracks
 * the nesting level across the synchronous call stack.
 */
let depth = 0;

const savepointName = (level: number): string => `f43sp_${level}`;

export const withTransaction = <T>(db: Database.Database, fn: () => T): T => {
  const level = ++depth;
  const savepoint = savepointName(level);
  const isOutermost = level === 1;
  db.exec(isOutermost ? 'BEGIN' : `SAVEPOINT ${savepoint}`);
  try {
    const result = fn();
    db.exec(isOutermost ? 'COMMIT' : `RELEASE ${savepoint}`);
    return result;
  } catch (error) {
    if (isOutermost) {
      db.exec('ROLLBACK');
    } else {
      db.exec(`ROLLBACK TO ${savepoint}`);
      db.exec(`RELEASE ${savepoint}`);
    }
    throw error;
  } finally {
    depth -= 1;
  }
};