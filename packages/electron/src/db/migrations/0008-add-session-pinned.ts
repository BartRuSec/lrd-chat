import type { Migration } from './types.js';

/**
 * Adds `sessions.pinned` — pinned chats render at the very top of the list
 * (root level, above categories). Defaults to 0 so existing sessions are
 * unaffected; order among pinned chats is their existing `sort_order`.
 */
export const migration0008: Migration = {
  version: 8,
  description: 'Add pinned flag to sessions',
  up(db) {
    db.exec(`ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;`);
  },
};
