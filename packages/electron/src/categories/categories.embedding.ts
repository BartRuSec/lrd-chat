import { getDb } from '../db/db.js';
import { MAX_ACTIVE_CLASSIFY_CATEGORIES } from '@lrdchat/constants';
import type { Category } from '../types.js';

/**
 * Private: the embedding-invalidation decision and the
 * `MAX_ACTIVE_CLASSIFY_CATEGORIES` cap check — both specifically about a
 * category's participation in embedding-based classification, not plain
 * category CRUD. Only `categories.ts` imports this.
 */

/**
 * Reads the `categories` table directly (rather than going through
 * `categories.data.ts`) because it's a narrow, single-purpose COUNT query
 * that exists only to support `checkActiveClassifyCap` — adding it to the
 * data entry's public surface for one internal caller would be a bigger
 * footprint than the one-line query itself.
 */
const countOtherActiveClassifyCategories = (excludingId: string): number =>
  (
    getDb().prepare('SELECT COUNT(*) AS n FROM categories WHERE auto_classify_active = 1 AND id != ?').get(excludingId) as {
      n: number;
    }
  ).n;

/**
 * Throws once `MAX_ACTIVE_CLASSIFY_CATEGORIES` other categories already have
 * `autoClassifyActive` on — bounds how many cached vectors one
 * classification ever compares against. The GUI mirrors this cap so the
 * common case never reaches it. A no-op when `active` is false — turning a
 * category OFF never needs checking.
 */
export const checkActiveClassifyCap = (categoryId: string, active: boolean): void => {
  if (active && countOtherActiveClassifyCategories(categoryId) >= MAX_ACTIVE_CLASSIFY_CATEGORIES) {
    throw new Error(`setCategoryContent: maximum of ${MAX_ACTIVE_CLASSIFY_CATEGORIES} auto-classify categories already reached`);
  }
};

/**
 * Whether a content edit actually changed the text that feeds the embedding
 * (`categoryEmbeddingText`) — if not, the cached embedding is still valid
 * and `setCategoryContent` should leave it alone.
 */
export const contentChanged = (existing: Category, name: string, description: string): boolean =>
  name !== existing.name || description !== existing.description;

/**
 * Rename always invalidates the cached embedding — the name feeds the
 * embedding text, so there's no "did it change" question to ask, unlike a
 * content edit (which might touch only the `active` flag).
 */
export const RENAME_ALWAYS_INVALIDATES = true;
