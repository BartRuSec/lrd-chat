import type Database from 'better-sqlite3';
import { BASE_SCHEMA_SQL, BASE_VERSION } from './schema/baseSchema.js';
import { MIGRATIONS } from './migrations/index.js';
import type { Migration } from './migrations/types.js';

/**
 * Applies whatever `migrations` remain pending, on top of `baseVersion`.
 * Fresh install (user_version 0) and upgrading an existing database share
 * this exact same loop — a fresh DB just also runs the base schema first —
 * so there is no separate "schema for new installs" to keep in sync by hand.
 *
 * No transaction wraps a migration: each `up()` commits its own DDL/DML,
 * then `user_version` is bumped. A future migration may need to toggle
 * `PRAGMA foreign_keys` (e.g. to rebuild a table with cascading FKs) — that
 * pragma is a no-op inside an active transaction, so wrapping this loop in
 * one would silently break such a migration.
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
    migration.up(db);
    db.pragma(`user_version = ${migration.version}`);
  }
}

export function initSchema(db: Database.Database): void {
  runMigrations(db, MIGRATIONS, BASE_VERSION);
}
