import type { Migration } from './types.js';

/**
 * Adds `embedding_count`: a category's `embedding` is no longer just the
 * name+description text embedded once — it's a running centroid over that
 * seed PLUS every session folded in at assignment time (see
 * `foldSessionIntoCategoryCentroid` in `db.ts`). `embedding_count` is the
 * running mean's denominator (seed counts as 1), so folding in a new member
 * is `centroid = normalize((centroid*count + sessionVec) / (count+1))`
 * without needing to store each member's own vector.
 *
 * Existing rows (all pre-dating this change, so `embedding` is either NULL
 * or a bare seed embedding with no folded members yet) get `embedding_count
 * = 0` for a NULL embedding, `1` for an existing seed embedding — matches
 * what a fresh `saveCategoryEmbeddings` write would have produced under the
 * old single-seed scheme.
 */
export const migration0006: Migration = {
  version: 6,
  description: "Add categories.embedding_count for the running seed+members centroid",
  up(db) {
    db.exec(`ALTER TABLE categories ADD COLUMN embedding_count INTEGER NOT NULL DEFAULT 0;`);
    db.exec(`UPDATE categories SET embedding_count = 1 WHERE embedding IS NOT NULL;`);
  },
};
