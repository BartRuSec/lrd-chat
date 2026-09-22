import type { Category, Session } from '../types';

export interface SessionGroup {
  category: Category;
  sessions: Session[];
}

export interface SessionGrouping {
  topLevelSessions: Session[];
  groups: SessionGroup[];
}

/**
 * Pure sidebar grouping (no stores — the Sidebar feeds it its
 * search-filtered list). Layout contract: the top-level (no-category) block
 * first in INPUT order (store order = `sort_order`), then one block per
 * category in the `categories` array order.
 *
 * Inside a category sessions keep INPUT order (store order = DB
 * `sort_order ASC, id ASC` = user-defined / insertion order) — in-list
 * order is drag-reorderable, so recency is deliberately NOT applied (and
 * `setSessionCategory` appends at the end of the destination list rather
 * than bumping `updated_at`).
 *
 * Defensive fallback: a session whose `categoryId` matches no loaded
 * category lands at the top level (e.g. a category deleted in `'only'` mode
 * before the store's sessions array is remapped).
 *
 * Empty categories still produce a group with `sessions: []` — their header
 * stays visible.
 */
export const buildSessionGroups = (sessions: Session[], categories: Category[]): SessionGrouping => {
  const categoryIds = new Set(categories.map((c) => c.id));
  const topLevelSessions = sessions.filter(
    (s) => s.categoryId === null || !categoryIds.has(s.categoryId)
  );
  const groups = categories.map((category) => ({
    category,
    // Input order = in-list order (user-defined; see the doc comment).
    sessions: sessions.filter((s) => s.categoryId === category.id),
  }));
  return { topLevelSessions, groups };
};
