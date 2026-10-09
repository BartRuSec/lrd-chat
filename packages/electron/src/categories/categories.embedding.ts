import { countOtherActiveClassifyCategories } from './categories.embedding.data.js';
import { MAX_ACTIVE_CLASSIFY_CATEGORIES } from '@lrd-chat/shared/constants';
import type { Category } from '../types.js';

/**
 * Private: the embedding-invalidation decision and the
 * `MAX_ACTIVE_CLASSIFY_CATEGORIES` cap check — both specifically about a
 * category's participation in embedding-based classification, not plain
 * category CRUD. Only `categories.ts` imports this.
 */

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
