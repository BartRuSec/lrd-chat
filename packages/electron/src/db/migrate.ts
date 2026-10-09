import type Database from 'better-sqlite3';
import { BASE_SCHEMA_SQL, BASE_VERSION } from './schema/baseSchema.js';
import { MIGRATIONS } from './migrations/index.js';
import type { Migration } from './migrations/types.js';
import { withTransaction } from './transaction.js';

/**
 * Applies whatever `migrations` remain pending, on top of `baseVersion`.
 * Fresh install (user_version 0) and upgrading an existing database share
 * this exact same loop — a fresh DB just also runs the base schema first —
 * so there is no separate "schema for new installs" to keep in sync by hand.
 *
 * Each migration's `up()` is wrapped in a transaction BY DEFAULT (when
 * `transactional` is not `false`), via `withTransaction`: a crash mid-`up()`
 * ROLLBACKs, leaving no partial schema behind, and the `user_version` bump
 * below stays OUTSIDE the transaction (after it commits) so an interrupted
 * migration is simply re-applied on the next run. A migration opts OUT by
 * setting `transactional: false` — required for the two cases where wrapping
 * would break it: (a) it self-manages its own `BEGIN`/`COMMIT`/`ROLLBACK`
 * (the wrapper's `BEGIN` would make its inner one throw "cannot start a
 * transaction within a transaction"), and (b) it must toggle
 * `PRAGMA foreign_keys` (e.g. to rebuild a table with cascading FKs) — that
 * pragma is a no-op inside an active transaction, so it must run with no
 * transaction open.
 *
 * `migrations`/`baseVersion` are parameters (rather than reading the real
 * registry directly) so the mechanism itself is testable without waiting
 * for the first real migration to exist.
 */
export function runMigrations(db: Database.Database, migrations: Migration[], baseVersion: number): void {
  const version = db.pragma('user_version', { simple: true }) as number;
  const schemaVersion = migrations.length > 0 ? migrations[migrations.length - 1].version : baseVersion;

  if (version === schemaVersion) return;
  if (version > schemaVersion) {
    throw new Error(`Unsupported database schema version: ${version}`);
  }

  let current = version;
  if (current === 0) {
    db.exec(BASE_SCHEMA_SQL);
    db.pragma(`user_version = ${baseVersion}`);
    current = baseVersion;
  }

  for (const migration of migrations.filter((m) => m.version > current)) {
    // Default: wrap in a transaction so a mid-up() crash ROLLBACKs and leaves
    // no partial schema. `transactional: false` migrations (self-managed
    // transaction, or a PRAGMA foreign_keys toggle) are left unwrapped — see
    // the doc comment above for why wrapping those would break them.
    if (migration.transactional !== false) {
      withTransaction(db, () => migration.up(db));
    } else {
      migration.up(db);
    }
    db.pragma(`user_version = ${migration.version}`);
  }
}

export function initSchema(db: Database.Database): void {
  runMigrations(db, MIGRATIONS, BASE_VERSION);
}
