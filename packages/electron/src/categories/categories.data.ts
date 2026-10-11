import { getDb } from '../db/db.js';
import type { Category } from '../types.js';
import type { CategoryRow } from './categories.types.js';
import { getCategoriesNeedingEmbeddingRows } from './categories.embedding.data.js';

/**
 * Entry point — persistence for the `categories` table. The only file
 * outside this module anyone (including `classification/`'s documented
 * exception) may import for categories persistence.
 */

/** Exported for `classification/`'s documented exception — it still runs its own raw SQL on
 *  `categories` until its own cleanup phase; until then it needs this to map rows itself. */
export const rowToCategory = (row: CategoryRow): Category => ({
  id: row.id,
  name: row.name,
  description: row.description,
  collapsed: row.collapsed === 1,
  autoClassifyActive: row.auto_classify_active === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/**
 * Inserts a category at the END of the user-defined order: `sort_order` is
 * the current maximum + 1, with an explicit NULL guard — `MAX()` of an empty
 * table is NULL and `NULL + 1 = NULL` would violate the NOT NULL column
 * (and a stored NULL would sort first under `ORDER BY sort_order ASC`).
 * Name validation is `categories.ts`'s job — this takes an already-trimmed,
 * non-empty name.
 */
export const insertCategory = (name: string): Category => {
  const now = Date.now();
  const id = crypto.randomUUID();
  const db = getDb();
  const maxRow = db.prepare('SELECT MAX(sort_order) AS max_so FROM categories').get() as { max_so: number | null };
  const sortOrder = maxRow.max_so === null ? 0 : maxRow.max_so + 1;
  db.prepare('INSERT INTO categories (id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, name, sortOrder, now, now);
  return {
    id,
    name,
    description: '',
    collapsed: false,
    autoClassifyActive: false,
    createdAt: now,
    updatedAt: now,
  };
};

export const getAllCategories = (): Category[] => {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM categories ORDER BY sort_order ASC, id ASC');
  return (stmt.all() as CategoryRow[]).map(rowToCategory);
};

export const getCategory = (id: string): Category | null => {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM categories WHERE id = ?');
  const row = stmt.get(id) as CategoryRow | undefined;
  return row ? rowToCategory(row) : null;
};

/**
 * Classification read exception (see `classification/AGENTS.md`): several categories' identity
 * columns (`id`, `name`, `description`) by their ids, in one `IN (...)` query — `runCalibration`
 * loads the seed-embedding text for every qualifying category this way. Returns only the rows
 * whose id matched (ids that don't exist are simply absent from the result).
 */
export const getCategoriesByIds = (categoryIds: string[]): Array<{ id: string; name: string; description: string }> => {
  const placeholders = categoryIds.map(() => '?').join(',');
  const rows = getDb()
    .prepare(`SELECT id, name, description FROM categories WHERE id IN (${placeholders})`)
    .all(...categoryIds) as Array<{ id: string; name: string; description: string }>;
  const order = new Map(categoryIds.map((id, i) => [id, i]));
  return rows.filter((r) => order.has(r.id)).sort((x, y) => order.get(x.id)! - order.get(y.id)!);
};

/** Transaction-naive: just the `categories` row. `categories.ts`'s `deleteCategory` wraps this
 *  (for `'with-sessions'` mode) together with the per-session public `deleteSession` calls in one
 *  transaction (the nested calls join it via `withTransaction`'s savepoint re-entrancy); the
 *  `'only'` mode calls this standalone, no transaction needed. */
export const deleteCategoryRow = (id: string): void => {
  getDb().prepare('DELETE FROM categories WHERE id = ?').run(id);
};

/**
 * Exact mirror of `sessions.data.ts`'s `reorderSessions` for the category
 * order: rewrites `sort_order = 0..n-1` (top-first) over the given ids, all
 * in one transaction. Unknown ids throw in the pre-check, before the
 * transaction opens.
 */
export const reorderCategories = (orderedIds: string[]): void => {
  const db = getDb();
  const stored = (db.prepare('SELECT id FROM categories').all() as Array<{ id: string }>).map((r) => r.id);
  const storedSet = new Set(stored);
  for (const id of orderedIds) {
    if (!storedSet.has(id)) throw new Error(`reorderCategories: unknown category id '${id}'`);
  }
  db.exec('BEGIN');
  try {
    const stmt = db.prepare('UPDATE categories SET sort_order = ? WHERE id = ?');
    orderedIds.forEach((id, index) => stmt.run(index, id));
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');
};

/**
 * Toggles a category's persisted collapse state. The unknown-id check is
 * a PRE-CHECK so a bad id throws before anything is written (same
 * contract as `deleteCategoryRow`'s caller). Deliberately no `updated_at`
 * bump — collapse is a view setting, not category content.
 */
export const setCategoryCollapsed = (id: string, collapsed: boolean): void => {
  const db = getDb();
  const existing = db.prepare('SELECT id FROM categories WHERE id = ?').get(id);
  if (!existing) throw new Error(`setCategoryCollapsed: unknown category id '${id}'`);
  db.prepare('UPDATE categories SET collapsed = ? WHERE id = ?').run(collapsed ? 1 : 0, id);
};

/**
 * Raw write for a category's name/description/auto-classify flag, driven by
 * `invalidateEmbedding` rather than deciding it itself — `categories.ts`'s
 * `categories.embedding.ts` makes that call (content change vs. rename
 * always invalidating vs. a pure active-flag flip that doesn't). Bumps
 * `updated_at` unconditionally — name/description/active are category
 * content, unlike `setCategoryCollapsed`'s view setting.
 */
export const writeCategoryContent = (
  id: string,
  content: { name: string; description: string; active: boolean; invalidateEmbedding: boolean },
): void => {
  const db = getDb();
  if (content.invalidateEmbedding) {
    db.prepare(
      'UPDATE categories SET name = ?, description = ?, auto_classify_active = ?, embedding = NULL, embedding_model = NULL, embedding_count = 0, updated_at = ? WHERE id = ?',
    ).run(content.name, content.description, content.active ? 1 : 0, Date.now(), id);
  } else {
    db.prepare('UPDATE categories SET auto_classify_active = ?, updated_at = ? WHERE id = ?').run(
      content.active ? 1 : 0,
      Date.now(),
      id,
    );
  }
};

/**
 * Active categories whose embedding is missing, or was computed with a different embedding
 * source than `model` — `classification/`'s documented read exception (see
 * `classification/AGENTS.md`) imports this directly, the same as `getCategory`.
 */
export const getCategoriesNeedingEmbedding = (model: string): Category[] =>
  getCategoriesNeedingEmbeddingRows(model).map(rowToCategory);

export {
  categoryHasEmbedding,
  getActiveClassifiableCategoryEmbeddings,
  setCategoryEmbedding,
  foldSessionIntoCategoryCentroid,
  foldSessionsIntoCategoryCentroid,
  unfoldSessionFromCategoryCentroid,
  countOtherActiveClassifyCategories,
} from './categories.embedding.data.js';
