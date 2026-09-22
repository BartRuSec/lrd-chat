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
 * Inside a category sessions sort `updatedAt DESC` (tie-break `id ASC`) —
 * recency, since in-category sessions are not drag-reordered and
 * `setSessionCategory` deliberately does not bump `updated_at`.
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
    sessions: sessions
      .filter((s) => s.categoryId === category.id)
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)),
  }));
  return { topLevelSessions, groups };
};
