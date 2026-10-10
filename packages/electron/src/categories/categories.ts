import { getDb } from '../db/db.js';
import { withTransaction } from '../db/transaction.js';
import type { Category, CategoryContentInput } from '../types.js';
import {
  insertCategory,
  getCategory,
  deleteCategoryRow,
  writeCategoryContent,
  getAllCategories,
  reorderCategories,
  setCategoryCollapsed,
} from './categories.data.js';
import { checkActiveClassifyCap, contentChanged, RENAME_ALWAYS_INVALIDATES } from './categories.embedding.js';
import { getSessionIdsByCategory } from '../sessions/sessions.js';
import { deleteSessionRow } from '../sessions/sessions.data.js';
import { deleteFtsForSession } from '../messages/messages.js';
import { notifier } from '../notify/notify.js';

/**
 * Entry point — the only file outside `categories/` anything may import for
 * categories logic. `createCategory`/`renameCategory`/`deleteCategory` (this
 * module's primary CRUD orchestration) are implemented directly here;
 * `categories.embedding.ts`'s embedding-invalidation decision and
 * active-classify cap check are a genuinely separate concern, kept private.
 * `CATEGORY_EVENTS` is this module's own IPC channel/handler list, registered
 * by `ipc/ipc.registry.ts` alongside `classification/classification.ts`'s
 * `CLASSIFICATION_CATEGORY_EVENTS`.
 */

export const createCategory = (name: string): Category => {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new Error('createCategory: name must not be empty');
  return insertCategory(trimmed);
};

/**
 * The refreshed row after a write. The id was just confirmed to exist and the
 * calling function is synchronous, so a miss means the write itself lost the
 * row — surfaced as the same "unknown category id" error its siblings throw.
 */
const readBack = (caller: string, id: string): Category => {
  const row = getCategory(id);
  if (!row) throw new Error(`${caller}: unknown category id '${id}'`);
  return row;
};

/**
 * Renames a category and returns the refreshed row, throwing for unknown
 * ids (same convention every sibling function here already uses). Sessions
 * are untouched — the FK references the id, not the name. Preserves the
 * existing description/auto-classify flag (a rename only ever changes the
 * name) by reading them back before writing through the same primitive
 * `setCategoryContent` uses, rather than a separate narrower UPDATE shape.
 */
export const renameCategory = (id: string, name: string): Category => {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new Error('renameCategory: name must not be empty');
  const existing = getCategory(id);
  if (!existing) throw new Error(`renameCategory: unknown category id '${id}'`);
  writeCategoryContent(id, {
    name: trimmed,
    description: existing.description,
    active: existing.autoClassifyActive,
    invalidateEmbedding: RENAME_ALWAYS_INVALIDATES,
  });
  return readBack('renameCategory', id);
};

/**
 * Replaces a category's name/description/auto-classify flag wholesale.
 * Unlike `setCategoryCollapsed` (a view setting), this DOES bump
 * `updated_at` — name/description/active are category content. Editing
 * later never retroactively touches existing session assignments: this
 * function only writes to `categories`.
 *
 * A name/description change invalidates the cached embedding (nulled, not
 * recomputed inline) — this stays instant/offline-capable; the next
 * classification that consults this category lazily recomputes it.
 * Activating auto-classify is rejected past the active-classify cap (see
 * `categories.embedding.ts`).
 */
export const setCategoryContent = (id: string, content: CategoryContentInput): Category => {
  const existing = getCategory(id);
  if (!existing) throw new Error(`setCategoryContent: unknown category id '${id}'`);
  checkActiveClassifyCap(id, content.active);
  const name = content.name.trim();
  const description = content.description.trim();
  writeCategoryContent(id, {
    name,
    description,
    active: content.active,
    invalidateEmbedding: contentChanged(existing, name, description),
  });
  return readBack('setCategoryContent', id);
};

/**
 * Deletes a category. The unknown-id check is a PRE-CHECK so a bad id
 * throws before anything is written.
 *
 * - `'with-sessions'`: one transaction — per-session `messages_fts` rows
 *   (via `messages/messages.ts`'s `deleteFtsForSession`), then the sessions
 *   themselves (via `sessions/sessions.data.ts`'s `deleteSessionRow`
 *   directly — a documented exception: going through `sessions.ts`'s public
 *   `deleteSession` would try to open a second, nested transaction), then
 *   the category.
 * - `'only'`: NO transaction — a single DELETE unassigns the category's
 *   sessions via the FK `ON DELETE SET NULL`. FK enforcement rides on
 *   `getDb()`'s connection-level `PRAGMA foreign_keys = ON`; the pragma is
 *   a no-op inside a transaction, so wrapping this in a transaction with
 *   scoped pragma handling would silently leave SET NULL off.
 */
export const deleteCategory = (id: string, mode: 'with-sessions' | 'only'): void => {
  const existing = getCategory(id);
  if (!existing) throw new Error(`deleteCategory: unknown category id '${id}'`);
  if (mode === 'with-sessions') {
    withTransaction(getDb(), () => {
      for (const sessionId of getSessionIdsByCategory(id)) {
        deleteFtsForSession(sessionId);
        deleteSessionRow(sessionId);
      }
      deleteCategoryRow(id);
    });
  } else {
    deleteCategoryRow(id);
  }
};

export { getAllCategories, getCategory, reorderCategories, setCategoryCollapsed };

/**
 * `CATEGORY_EVENTS`'s own channel handlers, one per channel — each wraps its
 * real function with the exact `Failed to X: ${error}` context the IPC layer
 * used to add. Kept separate from the real functions above (not folded into
 * them) so a direct/internal caller (and the direct-call tests) still sees
 * the plain, specific error — only the IPC-facing path adds this generic
 * safety-net context for whatever failure mode a function doesn't already
 * name itself.
 */
const listCategoriesChannel = (): Category[] => {
  try {
    return getAllCategories();
  } catch (error) {
    throw new Error(`Failed to list categories: ${error}`);
  }
};

const createCategoryChannel = (name: string): Category => {
  try {
    const category = createCategory(name);
    notifier.notifyChanged('categories');
    return category;
  } catch (error) {
    throw new Error(`Failed to create category: ${error}`);
  }
};

const renameCategoryChannel = (id: string, name: string): Category => {
  try {
    const category = renameCategory(id, name);
    notifier.notifyChanged('categories');
    return category;
  } catch (error) {
    throw new Error(`Failed to rename category: ${error}`);
  }
};

const deleteCategoryChannel = (id: string, mode: 'with-sessions' | 'only'): void => {
  try {
    deleteCategory(id, mode);
    notifier.notifyChanged('categories');
    // 'with-sessions' deletes sessions outright and 'only' unassigns them
    // (FK SET NULL) — the session list is stale either way.
    notifier.notifyChanged('sessions');
  } catch (error) {
    throw new Error(`Failed to delete category: ${error}`);
  }
};

const reorderCategoriesChannel = (orderedIds: string[]): void => {
  try {
    reorderCategories(orderedIds);
    notifier.notifyChanged('categories');
  } catch (error) {
    throw new Error(`Failed to reorder categories: ${error}`);
  }
};

const setCategoryCollapsedChannel = (id: string, collapsed: boolean): void => {
  try {
    setCategoryCollapsed(id, collapsed);
    notifier.notifyChanged('categories');
  } catch (error) {
    throw new Error(`Failed to update category: ${error}`);
  }
};

const setCategoryContentChannel = (id: string, content: CategoryContentInput): Category => {
  try {
    const category = setCategoryContent(id, content);
    notifier.notifyChanged('categories');
    return category;
  } catch (error) {
    throw new Error(`Failed to update category: ${error}`);
  }
};

export const CATEGORY_EVENTS = [
  { channel: 'categor:list', handler: listCategoriesChannel },
  { channel: 'categor:create', handler: createCategoryChannel },
  { channel: 'categor:rename', handler: renameCategoryChannel },
  { channel: 'categor:delete', handler: deleteCategoryChannel },
  { channel: 'categor:reorder', handler: reorderCategoriesChannel },
  { channel: 'categor:setCollapsed', handler: setCategoryCollapsedChannel },
  { channel: 'categor:setContent', handler: setCategoryContentChannel },
] as const;
