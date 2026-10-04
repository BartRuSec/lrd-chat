import { getDb } from '../db/db.js';
import { withTransaction } from '../db/transaction.js';
import type { Category, CategoryContentInput } from '../types.js';
import {
  insertCategory,
  getCategory,
  deleteCategoryRow,
  writeCategoryContent,
} from './categories.data.js';
import { checkActiveClassifyCap, contentChanged, RENAME_ALWAYS_INVALIDATES } from './categories.embedding.js';
import { getSessionIdsByCategory } from '../sessions/sessions.js';
import { deleteSessionRow } from '../sessions/sessions.data.js';
import { deleteFtsForSession } from '../messages/messages.js';

/**
 * Entry point — the only file outside `categories/` anything may import for
 * categories logic. `createCategory`/`renameCategory`/`deleteCategory` (this
 * module's primary CRUD orchestration) are implemented directly here;
 * `categories.embedding.ts`'s embedding-invalidation decision and
 * active-classify cap check are a genuinely separate concern, kept private.
 */

export const createCategory = (name: string): Category => {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new Error('createCategory: name must not be empty');
  return insertCategory(trimmed);
};

/**
 * Renames a category and returns the refreshed row, or `null` for unknown
 * ids (so the IPC handler can surface a clean "not found" error). Sessions
 * are untouched — the FK references the id, not the name. Preserves the
 * existing description/auto-classify flag (a rename only ever changes the
 * name) by reading them back before writing through the same primitive
 * `setCategoryContent` uses, rather than a separate narrower UPDATE shape.
 */
export const renameCategory = (id: string, name: string): Category | null => {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new Error('renameCategory: name must not be empty');
  const existing = getCategory(id);
  if (!existing) return null;
  writeCategoryContent(id, {
    name: trimmed,
    description: existing.description,
    active: existing.autoClassifyActive,
    invalidateEmbedding: RENAME_ALWAYS_INVALIDATES,
  });
  return getCategory(id);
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
export const setCategoryContent = (id: string, content: CategoryContentInput): Category | null => {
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
  return getCategory(id);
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

export { getAllCategories, getCategory, reorderCategories, setCategoryCollapsed } from './categories.data.js';
