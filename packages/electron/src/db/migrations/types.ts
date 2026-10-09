import type Database from 'better-sqlite3';

export interface Migration {
  /** The user_version this migration produces. */
  version: number;
  description: string;
  /**
   * Controls whether the runner (`migrate.ts`) wraps this `up()` in a
   * transaction. `undefined` — the default — means "transactional": the runner
   * wraps `up()` (via `withTransaction`) so a crash mid-`up()` ROLLBACKs and
   * leaves no partial schema. Set `transactional: false` ONLY for migrations
   * that wrapping would break — (a) they self-manage their own
   * `BEGIN`/`COMMIT`/`ROLLBACK` (the wrapper's `BEGIN` would make their inner
   * one throw "cannot start a transaction within a transaction"), or (b) they
   * must toggle `PRAGMA foreign_keys` (a no-op inside an active transaction).
   */
  transactional?: boolean;
  /** Must NOT touch `PRAGMA user_version` — the runner bumps it generically. */
  up(db: Database.Database): void;
}
