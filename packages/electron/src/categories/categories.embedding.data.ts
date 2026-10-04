import { getDb } from '../db/db.js';
import type { CategoryRow } from './categories.types.js';

/**
 * Private: persistence for the embedding/centroid columns on `categories`
 * (`embedding`, `embedding_model`, `embedding_count`) — raw blob
 * encode/decode and the read/write primitives `classification/` composes
 * into actual classification behavior. Re-exported through `categories.data.ts`,
 * the single data entry point `classification/`'s documented exceptions (see
 * `classification/AGENTS.md`) may import directly: the plain reads
 * (`getCategoriesNeedingEmbedding`, `categoryHasEmbedding`,
 * `getActiveClassifiableCategoryEmbeddings`) are its READ exception; writing
 * the embedding columns from here (`setCategoryEmbedding`, the `fold*`/`unfold*`
 * functions) is a separate, narrower WRITE exception — not the same thing.
 */

const decodeEmbedding = (blob: Buffer | null): Float32Array | null => {
  if (!blob) return null;
  return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / Float32Array.BYTES_PER_ELEMENT);
};

const encodeEmbedding = (vec: Float32Array): Buffer => {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
};

/**
 * Raw rows for active categories whose embedding is missing, or was computed with a different
 * embedding source than `model` — `categories.data.ts`'s `getCategoriesNeedingEmbedding` maps
 * these to `Category` with its own `rowToCategory` (kept out of this file to avoid a circular
 * import between the two).
 */
export const getCategoriesNeedingEmbeddingRows = (model: string): CategoryRow[] => {
  const db = getDb();
  return db
    .prepare(
      `SELECT * FROM categories
       WHERE auto_classify_active = 1 AND (embedding IS NULL OR embedding_model IS NULL OR embedding_model != ?)
       ORDER BY sort_order ASC, id ASC`,
    )
    .all(model) as CategoryRow[];
};

/** Whether a category has ever had a centroid computed (vs. brand new / just invalidated). */
export const categoryHasEmbedding = (categoryId: string): boolean => {
  const db = getDb();
  const row = db.prepare('SELECT embedding FROM categories WHERE id = ?').get(categoryId) as { embedding: Buffer | null } | undefined;
  return row?.embedding != null;
};

/**
 * Raw decoded embeddings for every active category with one, filtered to the EXACT embedding
 * source (`classification.centroid.ts`'s `getActiveClassifiableCategories` normalizes and drops
 * the nulls — this stays a plain decode so this file never depends on classification's vector
 * math).
 */
export const getActiveClassifiableCategoryEmbeddings = (
  model: string,
): Array<{ id: string; embedding: Float32Array | null }> => {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT id, embedding FROM categories WHERE auto_classify_active = 1 AND embedding IS NOT NULL AND embedding_model = ? ORDER BY sort_order ASC, id ASC',
    )
    .all(model) as Array<{ id: string; embedding: Buffer }>;
  return rows.map((r) => ({ id: r.id, embedding: decodeEmbedding(r.embedding) }));
};

/** Overwrites a category's centroid wholesale — used by a full rebuild (`classification.centroid.ts`'s `rebuildCategoryCentroid`, which computes `embedding` as seed + members summed). */
export const setCategoryEmbedding = (categoryId: string, embedding: Float32Array, model: string, memberCount: number): void => {
  getDb()
    .prepare('UPDATE categories SET embedding = ?, embedding_model = ?, embedding_count = ? WHERE id = ?')
    .run(encodeEmbedding(embedding), model, memberCount, categoryId);
};

/** Folds one more session's embedding into a category's running sum. No-op if the category has no embedding yet. */
export const foldSessionIntoCategoryCentroid = (categoryId: string, sessionVector: Float32Array): void => {
  const db = getDb();
  const row = db.prepare('SELECT embedding, embedding_count FROM categories WHERE id = ?').get(categoryId) as
    | { embedding: Buffer | null; embedding_count: number }
    | undefined;
  const existing = row ? decodeEmbedding(row.embedding) : null;
  if (!row || !existing) return;
  const summed = new Float32Array(existing.length);
  for (let i = 0; i < existing.length; i++) summed[i] = existing[i] + sessionVector[i];
  db.prepare('UPDATE categories SET embedding = ?, embedding_count = ? WHERE id = ?').run(
    encodeEmbedding(summed),
    row.embedding_count + 1,
    categoryId,
  );
};

/** Batched variant of `foldSessionIntoCategoryCentroid` for several sessions landing in the same category at once — one read/write instead of one per session. */
export const foldSessionsIntoCategoryCentroid = (categoryId: string, sessionVectors: Float32Array[]): void => {
  if (sessionVectors.length === 0) return;
  const db = getDb();
  const row = db.prepare('SELECT embedding, embedding_count FROM categories WHERE id = ?').get(categoryId) as
    | { embedding: Buffer | null; embedding_count: number }
    | undefined;
  const existing = row ? decodeEmbedding(row.embedding) : null;
  if (!row || !existing) return;
  const summed = new Float32Array(existing.length);
  for (let i = 0; i < existing.length; i++) {
    summed[i] = existing[i] + sessionVectors.reduce((sum, v) => sum + v[i], 0);
  }
  db.prepare('UPDATE categories SET embedding = ?, embedding_count = ? WHERE id = ?').run(
    encodeEmbedding(summed),
    row.embedding_count + sessionVectors.length,
    categoryId,
  );
};

/** Exact inverse of `foldSessionIntoCategoryCentroid`. No-op when there's nothing real to remove (`embedding_count <= 1`, only the seed). */
export const unfoldSessionFromCategoryCentroid = (categoryId: string, sessionVector: Float32Array): void => {
  const db = getDb();
  const row = db.prepare('SELECT embedding, embedding_count FROM categories WHERE id = ?').get(categoryId) as
    | { embedding: Buffer | null; embedding_count: number }
    | undefined;
  const existing = row ? decodeEmbedding(row.embedding) : null;
  if (!row || !existing || row.embedding_count <= 1) return;
  const subtracted = new Float32Array(existing.length);
  for (let i = 0; i < existing.length; i++) subtracted[i] = existing[i] - sessionVector[i];
  db.prepare('UPDATE categories SET embedding = ?, embedding_count = ? WHERE id = ?').run(
    encodeEmbedding(subtracted),
    row.embedding_count - 1,
    categoryId,
  );
};

/** Narrow single-purpose COUNT backing `categories.embedding.ts`'s `checkActiveClassifyCap` — not worth a public surface beyond that one caller. */
export const countOtherActiveClassifyCategories = (excludingId: string): number =>
  (
    getDb().prepare('SELECT COUNT(*) AS n FROM categories WHERE auto_classify_active = 1 AND id != ?').get(excludingId) as {
      n: number;
    }
  ).n;
