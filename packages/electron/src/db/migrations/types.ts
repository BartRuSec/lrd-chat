import type Database from 'better-sqlite3';

export interface Migration {
  /** The user_version this migration produces. */
  version: number;
  description: string;
  /** Must NOT touch `PRAGMA user_version` — the runner bumps it generically. */
  up(db: Database.Database): void;
}
