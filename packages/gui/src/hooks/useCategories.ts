import { useCallback, useEffect, useState } from 'react';
import type { Category, CategoryContentInput, ClassifyAllResult } from '../types';
import { eventsChannel, subscribeDataChanged } from '../utils/eventsChannel';
import { useChatStore } from '../stores/chatStore';
import { purgeNavigation } from './useSessions';

const EMPTY_CATEGORIES: Category[] = [];

/**
 * Named session-category data the main process owns (SQLite is the single
 * source of truth — the renderer keeps no shared copy). `useCategories` is
 * plain per-component React state: fetch `categor:list` on mount and
 * re-fetch on the main process's `data:changed` broadcast (domain
 * `categories`). The actions are plain awaited `categor:*` invokes that patch
 * nothing locally — the broadcast is what re-reads the views. Cross-store
 * side effects (deleting a category's sessions) still go through
 * `chatStore` (abort) and the shared `purgeNavigation` cleanup — no import
 * cycle (`useSessions` never imports this module).
 */

/** Throws on failure (incl. empty name) — the caller toasts. */
const createCategory = async (name: string): Promise<Category> => {
  return eventsChannel().createCategory(name);
};

/** Throws on failure (incl. unknown id) — the caller toasts. */
const renameCategory = async (id: string, name: string): Promise<void> => {
  await eventsChannel().renameCategory(id, name);
};

/**
 * Deletes a category. Throws on failure — the caller toasts. The cross-store
 * side effects are local renderer state (session list, in-flight turns), NOT
 * the category views — those re-read via the `data:changed` broadcast.
 */
const deleteCategory = async (id: string, mode: 'with-sessions' | 'only'): Promise<void> => {
  // Snapshot the category's session ids BEFORE the DB delete (the list is
  // backend-owned — read it fresh via IPC).
  const allSessions = await eventsChannel().getAllSessions();
  const ids = allSessions.filter((s) => s.categoryId === id).map((s) => s.id);

  // Abort in-flight generations BEFORE the DB delete — the same
  // abort-before-DB-delete contract as a session delete (only when the
  // sessions are actually deleted).
  if (mode === 'with-sessions') {
    for (const sessionId of ids) {
      useChatStore.getState().abortSession(sessionId);
    }
  }

  await eventsChannel().deleteCategory(id, mode);

  // The main process broadcasts `sessions` + `categories` — the list
  // re-reads (FK ON DELETE SET NULL, or the deleted rows). Only navigation
  // state (active/pending/pendingResponses) is cleaned up locally.
  if (mode === 'with-sessions') {
    // An empty category → ids === [] → the guard inside purge no-ops.
    purgeNavigation(ids);
  }
};

/** Throws on failure — the caller toasts. */
const reorderCategories = async (orderedIds: string[]): Promise<void> => {
  await eventsChannel().reorderCategories(orderedIds);
};

/** Toggles a category's persisted collapse state. Throws on failure (incl. unknown id) — the caller toasts. */
const setCategoryCollapsed = async (id: string, collapsed: boolean): Promise<void> => {
  await eventsChannel().setCategoryCollapsed(id, collapsed);
};

/** Sets every category whose collapse state differs. Throws on failure — the caller toasts. */
const setAllCategoriesCollapsed = async (
  categories: Category[],
  collapsed: boolean,
): Promise<void> => {
  await Promise.all(
    categories
      .filter((c) => Boolean(c.collapsed) !== collapsed)
      .map((c) => setCategoryCollapsed(c.id, collapsed)),
  );
};

/** Replaces a category's name/description/auto-classify flag wholesale. Throws (incl. past the active-classify cap) — the caller toasts. */
const setCategoryContent = async (id: string, content: CategoryContentInput): Promise<void> => {
  await eventsChannel().setCategoryContent(id, content);
};

/**
 * "Autoclassify": classifies every currently-unassigned session by embedding similarity
 * against ALL active categories, assigning each to its single best match. Throws — the
 * caller toasts. The main process broadcasts `sessions` + `categories` when the bulk
 * assign commits, so the list refetches on its own — no manual reload.
 */
const classifyAll = async (limit?: number): Promise<ClassifyAllResult> => {
  // Embeddings config is main-process-owned — only the limit crosses IPC.
  const result = await eventsChannel().classifyAll(limit); // throws on failure — the caller toasts
  return result;
};

/**
 * Expands a category if it's currently collapsed — fired when a turn's auto-
 * classification (the main process's post-turn classification) moves a session into it, so the
 * sidebar reveals where the session landed (and a background session's
 * pending-response dot stays visible) without forcing the current view.
 * No-op if already expanded or the id is unknown. Called from a non-React
 * context, so it reads the list on demand (there is no shared renderer copy
 * to consult). Fire-and-forget: a failure here is non-fatal (worst case the
 * category just stays collapsed), so it logs rather than throws/toasts.
 */
export const expandCategoryIfCollapsed = (id: string): void => {
  void (async () => {
    try {
      const categories = await eventsChannel().getCategories();
      if (categories.find((c) => c.id === id)?.collapsed) await setCategoryCollapsed(id, false);
    } catch (e) {
      console.error('Failed to auto-expand category:', e);
    }
  })();
};

/**
 * React binding over the category list: plain component state, fetch on
 * mount, re-fetch on the `data:changed` broadcast. Same shape as `useSessions`
 * (state + actions, one surface). `categories` is a stable empty array until
 * the first response lands (never a fabricated `[]` identity per render, so
 * the Sidebar's memos stay stable). The Sidebar pairs it with a local
 * `useMemo` over `buildSessionGroups`; there is deliberately no
 * `useSessionGroups` hook because search filtering is Sidebar-local.
 */
export const useCategories = () => {
  const [data, setData] = useState<Category[] | null>(null);
  const [loaded, setLoaded] = useState(false);

  const loadCategories = useCallback((): Promise<void> =>
    eventsChannel()
      .getCategories()
      .then((data) => setData(data))
      .catch((e: unknown) => console.error('Failed to load categories from main process:', e))
      .then(() => setLoaded(true)), []);

  useEffect(() => {
    void loadCategories();
    return subscribeDataChanged((payload) => {
      if (payload.domain === 'categories') void loadCategories();
    });
  }, [loadCategories]);

  return {
    categories: data ?? EMPTY_CATEGORIES,
    isLoading: !loaded,
    loadCategories,
    createCategory,
    renameCategory,
    deleteCategory,
    reorderCategories,
    setCategoryCollapsed,
    setAllCategoriesCollapsed,
    setCategoryContent,
    classifyAll,
  };
};
