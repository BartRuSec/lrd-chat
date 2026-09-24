import type { Migration } from './types.js';

/**
 * Adds `messages.tool_calls` (JSON-serialized persisted tool chips) for
 * databases that already exist. Fresh installs get this column straight from
 * `BASE_SCHEMA_SQL` instead — see the "Schema Migrations" convention in
 * `docs/CONVENTIONS.md` for why both are kept in sync.
 */
export const migration0002: Migration = {
  version: 2,
  description: 'Add messages.tool_calls (JSON-serialized persisted tool chips)',
  up(db) {
    db.exec('ALTER TABLE messages ADD COLUMN tool_calls TEXT');
  },
};
