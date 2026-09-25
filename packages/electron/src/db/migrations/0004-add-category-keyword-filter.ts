import type { Migration } from './types.js';

/**
 * Adds the keyword-filter columns to `categories`: a JSON phrase list, a
 * match mode ('all' | 'any', validated in TS — not a CHECK constraint, so
 * this ALTER path and `baseSchema.ts`'s CREATE TABLE path are guaranteed to
 * produce an identical end state), and the active flag. All three default to
 * "no filter configured" so pre-existing categories are unaffected.
 */
export const migration0004: Migration = {
  version: 4,
  description: 'Add keyword-filter columns to categories (filter_phrases, filter_match_mode, filter_active)',
  up(db) {
    db.exec(`
      ALTER TABLE categories ADD COLUMN filter_phrases TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE categories ADD COLUMN filter_match_mode TEXT NOT NULL DEFAULT 'any';
      ALTER TABLE categories ADD COLUMN filter_active INTEGER NOT NULL DEFAULT 0;
    `);
  },
};
