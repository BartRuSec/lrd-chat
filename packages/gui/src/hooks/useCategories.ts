import { useCallback, useEffect, useState } from 'react';
import type { Category, CategoryContentInput, ClassifyAllResult } from '../types';
import { eventsChannel, subscribeDataChanged } from '../utils/eventsChannel';
import { useChatStore } from '../stores/chatStore';
import { useSessionStore } from '../stores/sessionStore';

const EMPTY_CATEGORIES: Category[] = [];

/**
 * Named session-category data the main process owns (SQLite is the single
 * source of truth — the renderer keeps no shared copy). `useCategories` is
 * plain per-component React state: fetch `categor:list` on mount and
 * re-fetch on the main process's `data:changed` broadcast (domain
 * `categories`). The actions are plain awaited `categor:*` invokes that patch
 * nothing locally — the broadcast is what re-reads the views. Cross-store
 * side effects (deleting a category's sessions) still go through
 * `sessionStore`/`chatStore` via `getState()` — no import cycle
 * (`sessionStore` never imports this module).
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
  // Snapshot the category's session ids BEFORE the DB delete.
  const ids = useSessionStore
    .getState()
    .sessions.filter((s) => s.categoryId === id)
    .map((s) => s.id);

  // Abort in-flight generations BEFORE the DB delete — the same
  // abort-before-DB-delete contract as sessionStore.deleteSession
  // (only when the sessions are actually deleted).
  if (mode === 'with-sessions') {
    for (const sessionId of ids) {
      useChatStore.getState().abortSession(sessionId);
    }
  }

  await eventsChannel().deleteCategory(id, mode);

  if (mode === 'with-sessions') {
    // An empty category → ids === [] → the purge's empty guard no-ops.
    useSessionStore.getState().purgeSessionsFromState(ids);
  } else {
    // Store hygiene — the DB already unassigned via FK ON DELETE SET NULL.
    const idSet = new Set(ids);
    useSessionStore.setState((state) => ({
      sessions: state.sessions.map((s) => (idSet.has(s.id) ? { ...s, categoryId: null } : s)),
    }));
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

/** Replaces a category's name/description/auto-classify flag wholesale. Throws (incl. past the active-classify cap) — the caller toasts. */
const setCategoryContent = async (id: string, content: CategoryContentInput): Promise<void> => {
  await eventsChannel().setCategoryContent(id, content);
};

/**
 * "Autoclassify": classifies every currently-unassigned session by embedding similarity
 * against ALL active categories, assigning each to its single best match. Throws — the
 * caller toasts. `reload` (default true) can be set false to skip the post-assign session
 * refresh for a renderer-driven multi-batch run — the caller reloads once after the whole run.
 */
const classifyAll = async (
  limit?: number,
  reload = true,
): Promise<ClassifyAllResult> => {
  // Embeddings config is main-process-owned — only the limit crosses IPC.
  const result = await eventsChannel().classifyAll(limit); // throws on failure — the caller toasts
  // A bulk op can change many sessions at once — unlike the single-session
  // per-turn path (sessionStore.applyAutoAssignedCategory), a full refresh
  // here is the appropriate tradeoff. Skipped when `reload` is false.
  if (reload && result.assigned > 0) await useSessionStore.getState().loadSessions();
  return result;
};

/**
 * Expands a category if it's currently collapsed — fired when a turn's auto-
 * classification (chatStore's finalizeTurn) moves a session into it, so the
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
    setCategoryContent,
    classifyAll,
  };
};
