import type { Migration } from './types.js';

/** Best-effort JSON-array-of-strings parse, mirroring `db.ts`'s `parsePhrasesJson` — malformed/foreign data degrades to `[]`. */
function parsePhrasesJson(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((p): p is string => typeof p === 'string');
  } catch {
    // fall through
  }
  return [];
}

/**
 * Replaces the keyword-filter columns with the embedding-classification
 * columns: `description` (optional extra signal), `embedding`/
 * `embedding_model` (cached vector + the model id it was computed with, so a
 * later switch of embeddings model invalidates stale vectors), and
 * `filter_active` renamed to `auto_classify_active` (same on/off meaning —
 * "participate in auto-classification" — just no longer tied to a phrase
 * filter). No separate "source changed" hash column: `setCategoryContent` and
 * `renameCategory` — the only write paths for name/description — each null
 * the cached embedding themselves on a content change, so there is nothing
 * left for a hash to detect.
 *
 * Existing `filter_phrases`, when non-empty, is seeded into `description` —
 * comma-joined — so a category the user already configured with keywords
 * (e.g. "React, React Native, JSX") keeps that as a starting hint instead of
 * losing the user's prior effort outright; they can edit or clear it.
 *
 * `filter_phrases`/`filter_match_mode` are then dropped outright (verified
 * supported by both `better-sqlite3` and the `node:sqlite` shim the test
 * suite runs against — SQLite has supported `DROP COLUMN` since 3.35).
 */
export const migration0005: Migration = {
  version: 5,
  description:
    'Replace category keyword-filter columns with embedding-classification columns (description, embedding, embedding_model, auto_classify_active)',
  up(db) {
    db.exec(`
      ALTER TABLE categories ADD COLUMN description TEXT NOT NULL DEFAULT '';
      ALTER TABLE categories ADD COLUMN embedding BLOB;
      ALTER TABLE categories ADD COLUMN embedding_model TEXT;
      ALTER TABLE categories RENAME COLUMN filter_active TO auto_classify_active;
    `);

    const rows = db.prepare('SELECT id, filter_phrases FROM categories').all() as Array<{
      id: string;
      filter_phrases: string;
    }>;
    const seedStmt = db.prepare('UPDATE categories SET description = ? WHERE id = ?');
    for (const row of rows) {
      const phrases = parsePhrasesJson(row.filter_phrases);
      if (phrases.length > 0) seedStmt.run(phrases.join(', '), row.id);
    }

    db.exec(`
      ALTER TABLE categories DROP COLUMN filter_phrases;
      ALTER TABLE categories DROP COLUMN filter_match_mode;
    `);
  },
};
