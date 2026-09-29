import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from '@testing-library/react';
import type { Category } from '../types';

/**
 * Mocked seams — everything else is the REAL categoryStore:
 * - `../db/client` (the IPC wrappers) — per-test resolved/rejected values
 * - `./sessionStore` — stateful fake so the cross-store contracts
 *   (abort-before-delete, purge vs unassign) are observable
 * - `./chatStore` — `abortSession` spy
 */
const mocks = vi.hoisted(() => ({
  getCategories: vi.fn(),
  createCategory: vi.fn(),
  renameCategory: vi.fn(),
  deleteCategory: vi.fn(),
  reorderCategories: vi.fn(),
  setCategoryCollapsed: vi.fn(),
  setCategoryContent: vi.fn(),
  classifyUnassigned: vi.fn(),
  abortSession: vi.fn(),
  loadSessions: vi.fn(),
  sessionState: {
    sessions: [] as Array<{ id: string; categoryId: string | null }>,
    purgeCalls: [] as string[][],
  },
}));

vi.mock('../db/client', () => ({
  getCategories: mocks.getCategories,
  createCategory: mocks.createCategory,
  renameCategory: mocks.renameCategory,
  deleteCategory: mocks.deleteCategory,
  reorderCategories: mocks.reorderCategories,
  setCategoryCollapsed: mocks.setCategoryCollapsed,
  setCategoryContent: mocks.setCategoryContent,
  classifyUnassigned: mocks.classifyUnassigned,
}));

vi.mock('./sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      sessions: mocks.sessionState.sessions,
      purgeSessionsFromState: (ids: string[]) => {
        mocks.sessionState.purgeCalls.push(ids);
        mocks.sessionState.sessions = mocks.sessionState.sessions.filter((s) => !ids.includes(s.id));
      },
      loadSessions: mocks.loadSessions,
    }),
    // The store's 'only'-mode branch writes through setState — the
    // stale-closure rule (never mutate the captured `state` parameter).
    setState: (updater: (s: unknown) => Record<string, unknown>) => {
      const partial = updater(mocks.sessionState);
      Object.assign(mocks.sessionState, partial);
    },
  },
}));

vi.mock('./chatStore', () => ({
  useChatStore: {
    getState: () => ({ abortSession: mocks.abortSession }),
    setState: vi.fn(),
  },
}));

import { useCategoryStore } from './categoryStore';

const flushPromises = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('categoryStore', () => {
  const makeCategory = (id: string, name: string): Category => ({
    id,
    name,
    description: '',
    collapsed: false,
    autoClassifyActive: false,
    createdAt: 1,
    updatedAt: 1,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sessionState.sessions = [];
    mocks.sessionState.purgeCalls = [];
    act(() => {
      useCategoryStore.setState({ categories: [], isLoading: false });
    });
  });

  it('loadCategories populates categories', async () => {
    mocks.getCategories.mockResolvedValue([makeCategory('c1', 'Work'), makeCategory('c2', 'Home')]);

    await act(async () => {
      await useCategoryStore.getState().loadCategories();
    });

    expect(useCategoryStore.getState().categories.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(useCategoryStore.getState().isLoading).toBe(false);
  });

  it('loadCategories failure → console.error, state untouched', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.getCategories.mockRejectedValue(new Error('ipc down'));

    await act(async () => {
      await expect(useCategoryStore.getState().loadCategories()).resolves.toBeUndefined();
    });

    expect(useCategoryStore.getState().categories).toEqual([]);
    expect(useCategoryStore.getState().isLoading).toBe(false);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('createCategory appends the returned category at the end; db rejection propagates, state untouched', async () => {
    const created = makeCategory('c-new', 'New');
    mocks.createCategory.mockResolvedValueOnce(created);

    let result: Category | undefined;
    await act(async () => {
      result = await useCategoryStore.getState().createCategory('New');
    });

    expect(mocks.createCategory).toHaveBeenCalledWith('New');
    expect(result).toEqual(created);
    expect(useCategoryStore.getState().categories).toEqual([created]);

    mocks.createCategory.mockRejectedValueOnce(new Error('db down'));
    await expect(
      act(async () => {
        await useCategoryStore.getState().createCategory('X');
      })
    ).rejects.toThrow('db down');
    // the failed create must not append anything
    expect(useCategoryStore.getState().categories).toEqual([created]);
  });

  it('renameCategory updates the entry in place (new object); db rejection propagates', async () => {
    const before = makeCategory('c1', 'Work');
    act(() => {
      useCategoryStore.setState({ categories: [before, makeCategory('c2', 'Home')] });
    });
    mocks.renameCategory.mockResolvedValueOnce(undefined);

    await act(async () => {
      await useCategoryStore.getState().renameCategory('c1', 'Work 2');
    });

    expect(mocks.renameCategory).toHaveBeenCalledWith('c1', 'Work 2');
    const [renamed, other] = useCategoryStore.getState().categories;
    expect(renamed).not.toBe(before); // new object, not the same reference
    expect(renamed).toMatchObject({ id: 'c1', name: 'Work 2' });
    expect(other).toMatchObject({ id: 'c2', name: 'Home' });

    mocks.renameCategory.mockRejectedValueOnce(new Error('db down'));
    await expect(
      act(async () => {
        await useCategoryStore.getState().renameCategory('c2', 'Nope');
      })
    ).rejects.toThrow('db down');
    expect(useCategoryStore.getState().categories[1]).toMatchObject({ name: 'Home' });
  });

  it("deleteCategory('only') removes the category AND maps matching sessions to categoryId: null (no purge)", async () => {
    act(() => {
      useCategoryStore.setState({ categories: [makeCategory('c1', 'Work'), makeCategory('c2', 'Home')] });
    });
    mocks.sessionState.sessions = [
      { id: 's1', categoryId: 'c1' },
      { id: 's2', categoryId: 'c1' },
      { id: 's3', categoryId: null },
    ];
    mocks.deleteCategory.mockResolvedValueOnce(undefined);

    await act(async () => {
      await useCategoryStore.getState().deleteCategory('c1', 'only');
    });

    expect(mocks.deleteCategory).toHaveBeenCalledWith('c1', 'only');
    expect(useCategoryStore.getState().categories.map((c) => c.id)).toEqual(['c2']);
    // the category's sessions survive, unassigned (the DB did this via FK —
    // the store mirrors it through setState with a NEW array)
    expect(mocks.sessionState.sessions.map((s) => [s.id, s.categoryId])).toEqual([
      ['s1', null],
      ['s2', null],
      ['s3', null],
    ]);
    expect(mocks.sessionState.purgeCalls).toEqual([]);
    expect(mocks.abortSession).not.toHaveBeenCalled();
  });

  it("deleteCategory('with-sessions') purges the category's sessions, aborts in-flight chats BEFORE the DB delete", async () => {
    act(() => {
      useCategoryStore.setState({ categories: [makeCategory('c1', 'Work'), makeCategory('c2', 'Home')] });
    });
    mocks.sessionState.sessions = [
      { id: 's1', categoryId: 'c1' },
      { id: 's2', categoryId: 'c2' },
    ];
    mocks.deleteCategory.mockResolvedValueOnce(undefined);

    await act(async () => {
      await useCategoryStore.getState().deleteCategory('c1', 'with-sessions');
    });

    expect(mocks.deleteCategory).toHaveBeenCalledWith('c1', 'with-sessions');
    expect(useCategoryStore.getState().categories.map((c) => c.id)).toEqual(['c2']);
    // only the category's session is purged — the other category's survives
    expect(mocks.sessionState.purgeCalls).toEqual([['s1']]);
    expect(mocks.sessionState.sessions.map((s) => s.id)).toEqual(['s2']);
    // abort-before-DB-delete contract (same as sessionStore.deleteSession)
    expect(mocks.abortSession).toHaveBeenCalledWith('s1');
    expect(mocks.abortSession.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.deleteCategory.mock.invocationCallOrder[0]
    );
  });

  it("deleteCategory('with-sessions') on an empty category no-ops the purge ([]) and still removes the category", async () => {
    act(() => {
      useCategoryStore.setState({ categories: [makeCategory('c1', 'Work')] });
    });
    mocks.sessionState.sessions = [];
    mocks.deleteCategory.mockResolvedValueOnce(undefined);

    await act(async () => {
      await useCategoryStore.getState().deleteCategory('c1', 'with-sessions');
    });

    expect(mocks.sessionState.purgeCalls).toEqual([[]]);
    expect(useCategoryStore.getState().categories).toEqual([]);
  });

  it('reorderCategories rewrites state order from the returned position list', async () => {
    const a = makeCategory('a', 'A');
    const b = makeCategory('b', 'B');
    const c = makeCategory('c', 'C');
    act(() => {
      useCategoryStore.setState({ categories: [a, b, c] });
    });
    mocks.reorderCategories.mockResolvedValueOnce(undefined);

    await act(async () => {
      await useCategoryStore.getState().reorderCategories(['c', 'a', 'b']);
    });

    expect(mocks.reorderCategories).toHaveBeenCalledWith(['c', 'a', 'b']);
    expect(useCategoryStore.getState().categories.map((x) => x.id)).toEqual(['c', 'a', 'b']);
  });

  it('setCategoryCollapsed maps the flag onto the row; db rejection propagates, state untouched', async () => {
    const work = makeCategory('c1', 'Work');
    const home = makeCategory('c2', 'Home');
    act(() => {
      useCategoryStore.setState({ categories: [work, home] });
    });
    mocks.setCategoryCollapsed.mockResolvedValueOnce(undefined);

    await act(async () => {
      await useCategoryStore.getState().setCategoryCollapsed('c1', true);
    });

    expect(mocks.setCategoryCollapsed).toHaveBeenCalledWith('c1', true);
    const [renamed, other] = useCategoryStore.getState().categories;
    expect(renamed).toMatchObject({ id: 'c1', collapsed: true });
    expect(renamed).not.toBe(work); // new object
    expect(other).toBe(home); // other rows untouched (same reference)

    // Error propagation: the db rejection rejects the action, state unchanged.
    mocks.setCategoryCollapsed.mockRejectedValueOnce(new Error('db down'));
    await expect(
      act(async () => {
        await useCategoryStore.getState().setCategoryCollapsed('c2', true);
      })
    ).rejects.toThrow('db down');
    expect(useCategoryStore.getState().categories[1]).toMatchObject({ id: 'c2', collapsed: false });
  });

  it('expandCategoryIfCollapsed calls setCategoryCollapsed(false) only when the category is currently collapsed', async () => {
    const collapsedCat = { ...makeCategory('c1', 'Work'), collapsed: true };
    const expandedCat = makeCategory('c2', 'Home'); // collapsed: false
    act(() => {
      useCategoryStore.setState({ categories: [collapsedCat, expandedCat] });
    });
    mocks.setCategoryCollapsed.mockResolvedValueOnce(undefined);

    await act(async () => {
      useCategoryStore.getState().expandCategoryIfCollapsed('c1');
    });

    expect(mocks.setCategoryCollapsed).toHaveBeenCalledWith('c1', false);
    expect(useCategoryStore.getState().categories[0]).toMatchObject({ id: 'c1', collapsed: false });
  });

  it('expandCategoryIfCollapsed no-ops for an already-expanded or unknown category', async () => {
    const expandedCat = makeCategory('c2', 'Home'); // collapsed: false
    act(() => {
      useCategoryStore.setState({ categories: [expandedCat] });
    });

    act(() => {
      useCategoryStore.getState().expandCategoryIfCollapsed('c2');
      useCategoryStore.getState().expandCategoryIfCollapsed('does-not-exist');
    });

    expect(mocks.setCategoryCollapsed).not.toHaveBeenCalled();
  });

  it('expandCategoryIfCollapsed logs rather than throws when the db call rejects', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const collapsedCat = { ...makeCategory('c1', 'Work'), collapsed: true };
    act(() => {
      useCategoryStore.setState({ categories: [collapsedCat] });
    });
    mocks.setCategoryCollapsed.mockRejectedValueOnce(new Error('db down'));

    await act(async () => {
      useCategoryStore.getState().expandCategoryIfCollapsed('c1');
      await flushPromises();
    });

    expect(spy).toHaveBeenCalledWith('Failed to auto-expand category:', expect.any(Error));
    spy.mockRestore();
  });

  it('setCategoryContent replaces the row with the returned category; db rejection propagates, state untouched', async () => {
    const before = makeCategory('c1', 'Work');
    act(() => {
      useCategoryStore.setState({ categories: [before] });
    });
    const updated = { ...before, description: 'client emails', autoClassifyActive: true };
    mocks.setCategoryContent.mockResolvedValueOnce(updated);

    await act(async () => {
      await useCategoryStore.getState().setCategoryContent('c1', { name: 'Work', description: 'client emails', active: true });
    });

    expect(mocks.setCategoryContent).toHaveBeenCalledWith('c1', { name: 'Work', description: 'client emails', active: true });
    expect(useCategoryStore.getState().categories[0]).toEqual(updated);

    mocks.setCategoryContent.mockRejectedValueOnce(new Error('cap reached'));
    await expect(
      act(async () => {
        await useCategoryStore.getState().setCategoryContent('c1', { name: 'Work', description: '', active: true });
      })
    ).rejects.toThrow('cap reached');
    expect(useCategoryStore.getState().categories[0]).toEqual(updated); // untouched
  });

  const embeddingsConfig = { apiEndpoint: 'http://localhost:8000/v1', apiKey: undefined, apiType: 'openai' as const, embeddingsModel: 'text-embedding-3-small' };

  it('classifyUnassigned returns the summary and refreshes sessions only when something was assigned', async () => {
    mocks.classifyUnassigned.mockResolvedValueOnce({ checked: 5, assigned: 2 });

    let result: { checked: number; assigned: number } | undefined;
    await act(async () => {
      result = await useCategoryStore.getState().classifyUnassigned('c1', 5, embeddingsConfig);
    });

    expect(mocks.classifyUnassigned).toHaveBeenCalledWith('c1', 5, embeddingsConfig);
    expect(result).toEqual({ checked: 5, assigned: 2 });
    expect(mocks.loadSessions).toHaveBeenCalledTimes(1);

    mocks.loadSessions.mockClear();
    mocks.classifyUnassigned.mockResolvedValueOnce({ checked: 3, assigned: 0 });
    await act(async () => {
      await useCategoryStore.getState().classifyUnassigned('c1', undefined, embeddingsConfig);
    });
    expect(mocks.loadSessions).not.toHaveBeenCalled(); // nothing changed — no refresh needed

    mocks.classifyUnassigned.mockRejectedValueOnce(new Error('db down'));
    await expect(
      act(async () => {
        await useCategoryStore.getState().classifyUnassigned('c1', undefined, embeddingsConfig);
      })
    ).rejects.toThrow('db down');
  });

  it('classifyUnassigned(reload: false) skips the session refresh even when something was assigned', async () => {
    mocks.classifyUnassigned.mockResolvedValueOnce({ checked: 5, assigned: 2 });

    let result: { checked: number; assigned: number } | undefined;
    await act(async () => {
      result = await useCategoryStore.getState().classifyUnassigned('c1', 25, embeddingsConfig, false);
    });

    expect(mocks.classifyUnassigned).toHaveBeenCalledWith('c1', 25, embeddingsConfig);
    expect(result).toEqual({ checked: 5, assigned: 2 });
    expect(mocks.loadSessions).not.toHaveBeenCalled();
  });
});
