import { create } from 'zustand';
import type { Category, CategoryContentInput, ClassifyUnassignedResult, ApiType } from '../types';
import * as db from '../db/client';
import { useSessionStore } from './sessionStore';
import { useChatStore } from './chatStore';

/**
 * Named session-category state. Deliberately NOT persisted — SQLite (the
 * `categories` table) is the source of truth, loaded on mount (mirrors
 * `mcpStore`'s philosophy). Cross-store reads go through `getState()` at
 * call time — no import cycle (`sessionStore` never imports this store).
 */
interface CategoryState {
  categories: Category[];
  isLoading: boolean;
  loadCategories: () => Promise<void>;
  createCategory: (name: string) => Promise<Category>;
  renameCategory: (id: string, name: string) => Promise<void>;
  deleteCategory: (id: string, mode: 'with-sessions' | 'only') => Promise<void>;
  reorderCategories: (orderedIds: string[]) => Promise<void>;
  /** Toggles a category's persisted collapse state (`categories.collapsed`, schema v12). */
  setCategoryCollapsed: (id: string, collapsed: boolean) => Promise<void>;
  /**
   * Expands a category if it's currently collapsed — fired when auto-assign
   * (`sessionStore.applyAutoAssignedCategory`) moves a session into it, so the
   * sidebar reveals where the session landed (and a background session's
   * pending-response dot stays visible) without forcing the current view.
   * No-op if already expanded or the id is unknown. Fire-and-forget: a
   * failure here is non-fatal (worst case the category just stays collapsed),
   * so it logs rather than throws/toasts.
   */
  expandCategoryIfCollapsed: (id: string) => void;
  /** Replaces a category's name/description/auto-classify flag wholesale. Throws (incl. past the active-classify cap) — the caller toasts. */
  setCategoryContent: (id: string, content: CategoryContentInput) => Promise<void>;
  /**
   * Classifies currently-unassigned sessions by embedding similarity against
   * ALL active categories, but only assigns a session to `categoryId` when
   * it is that session's best match. Throws — the caller toasts. `reload`
   * (default true) can be set false to skip the post-assign session refresh
   * — for a renderer-driven multi-batch run (see `Sidebar.runApplyFilter`),
   * reloading after every batch would multiply the cost the batching was
   * meant to keep visible-but-cheap; the caller reloads once after the whole
   * run instead.
   */
  classifyUnassigned: (
    categoryId: string,
    limit?: number,
    embeddingsConfig?: { apiEndpoint: string; apiKey?: string; apiType: ApiType; embeddingsModel?: string },
    reload?: boolean,
  ) => Promise<ClassifyUnassignedResult>;
}

export const useCategoryStore = create<CategoryState>()((set, get) => ({
  categories: [],
  isLoading: false,

  loadCategories: async () => {
    set({ isLoading: true });
    try {
      const categories = await db.getCategories();
      set({ categories, isLoading: false });
    } catch (e) {
      // Loading is non-fatal — the sidebar falls back to "no categories"
      // (every session renders at the top level). Mirrors loadSessions.
      console.error('Failed to load categories:', e);
      set({ isLoading: false });
    }
  },

  createCategory: async (name: string) => {
    const category = await db.createCategory(name); // throws on failure — the caller toasts
    set((state) => ({ categories: [...state.categories, category] })); // the DB appends at the end
    return category;
  },

  renameCategory: async (id: string, name: string) => {
    await db.renameCategory(id, name); // throws on failure (incl. unknown id) — the caller toasts
    set((state) => ({
      categories: state.categories.map((c) =>
        c.id === id ? { ...c, name, updatedAt: Date.now() } : c
      ),
    }));
  },

  deleteCategory: async (id: string, mode: 'with-sessions' | 'only') => {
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

    await db.deleteCategory(id, mode); // throws on failure — the caller toasts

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

    set((state) => ({ categories: state.categories.filter((c) => c.id !== id) }));
  },

  reorderCategories: async (orderedIds: string[]) => {
    await db.reorderCategories(orderedIds); // throws on failure — the caller toasts
    const position = new Map(orderedIds.map((id, index) => [id, index]));
    set((state) => {
      const reordered = state.categories
        .filter((c) => position.has(c.id))
        .sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
      // Categories NOT in the list keep their relative position (mirrors
      // sessionStore.reorderSessions' kept/reordered split).
      const kept = state.categories.filter((c) => !position.has(c.id));
      return { categories: [...kept, ...reordered] };
    });
  },

  setCategoryCollapsed: async (id: string, collapsed: boolean) => {
    await db.setCategoryCollapsed(id, collapsed); // throws on failure (incl. unknown id) — the caller toasts
    set((state) => ({
      categories: state.categories.map((c) => (c.id === id ? { ...c, collapsed } : c)),
    }));
  },

  expandCategoryIfCollapsed: (id: string) => {
    const category = get().categories.find((c) => c.id === id);
    if (!category?.collapsed) return;
    get()
      .setCategoryCollapsed(id, false)
      .catch((e) => console.error('Failed to auto-expand category:', e));
  },

  setCategoryContent: async (id: string, content: CategoryContentInput) => {
    const updated = await db.setCategoryContent(id, content); // throws on failure (incl. unknown id, the active-classify cap) — the caller toasts
    set((state) => ({ categories: state.categories.map((c) => (c.id === id ? updated : c)) }));
  },

  classifyUnassigned: async (categoryId, limit, embeddingsConfig, reload = true) => {
    const result = await db.classifyUnassigned(categoryId, limit, embeddingsConfig); // throws on failure — the caller toasts
    // A bulk op can change many rows at once — unlike the single-session
    // per-turn path (sessionStore.applyAutoAssignedCategory), a full refresh
    // here is the appropriate tradeoff. Skipped when `reload` is false (see
    // the interface doc comment).
    if (reload && result.assigned > 0) await useSessionStore.getState().loadSessions();
    return result;
  },
}));
