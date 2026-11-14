import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { Category, Session } from '../types';
import { useCategories, expandCategoryIfCollapsed } from './useCategories';
import { setEventsChannel, emitDataChanged } from '../test/eventsChannel';

/**
 * Mocked seams — everything else is the REAL useCategories module:
 * - the backend API (via `setEventsChannel`) — per-test resolved/rejected values
 * - `../stores/sessionStore` — stateful fake so the cross-store contracts
 *   (abort-before-delete, purge vs unassign) are observable
 * - `../stores/chatStore` — `abortSession` spy
 *
 * The hook keeps plain component state: it fetches on mount and re-fetches
 * on the main process's `data:changed` broadcast (simulated here with
 * `emitDataChanged`). The actions patch nothing locally — the broadcast's
 * re-read is what moves the view.
 */
const mocks = vi.hoisted(() => ({
  getCategories: vi.fn(),
  createCategory: vi.fn(),
  renameCategory: vi.fn(),
  deleteCategory: vi.fn(),
  reorderCategories: vi.fn(),
  setCategoryCollapsed: vi.fn(),
  setCategoryContent: vi.fn(),
  classifyAll: vi.fn(),
  getAllSessions: vi.fn(),
  abortSession: vi.fn(),
  pendingResponses: new Map<string, unknown>(),
  sessionState: {
    activeSessionId: null as string | null,
    pendingSessionId: null as string | null,
  },
}));

vi.mock('../stores/sessionStore', () => ({
  useSessionStore: {
    // Navigation-only store (Phase 4): purgeNavigation reads the cursor and
    // writes back through switchSession/setPendingSessionId.
    getState: () => ({
      activeSessionId: mocks.sessionState.activeSessionId,
      pendingSessionId: mocks.sessionState.pendingSessionId,
      switchSession: (id: string | null) => { mocks.sessionState.activeSessionId = id; },
      setPendingSessionId: (id: string | null) => { mocks.sessionState.pendingSessionId = id; },
      promotePendingToActive: () => {},
    }),
  },
}));

vi.mock('../stores/chatStore', () => ({
  useChatStore: {
    getState: () => ({ abortSession: mocks.abortSession, pendingResponses: mocks.pendingResponses }),
    setState: (partial: { pendingResponses?: Map<string, unknown> }) => {
      if (partial.pendingResponses) mocks.pendingResponses = partial.pendingResponses;
    },
  },
}));

const flushPromises = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Fresh backend double per test — also drops the previous test's `data:changed` subscriptions. */
const installChannel = (): void => {
  setEventsChannel({
    getCategories: mocks.getCategories,
    createCategory: mocks.createCategory,
    renameCategory: mocks.renameCategory,
    deleteCategory: mocks.deleteCategory,
    reorderCategories: mocks.reorderCategories,
    setCategoryCollapsed: mocks.setCategoryCollapsed,
    setCategoryContent: mocks.setCategoryContent,
    classifyAll: mocks.classifyAll,
    getAllSessions: mocks.getAllSessions,
  });
};

/**
 * Simulates the main process's `data:changed` broadcast for the categories
 * domain: mounted hooks re-read, and the next `categor:list` answers with
 * `list`.
 */
const emitCategories = async (list: Category[]): Promise<void> => {
  mocks.getCategories.mockResolvedValue(list);
  await act(async () => {
    emitDataChanged({ domain: 'categories' });
    await flushPromises();
  });
};

describe('useCategories (categories fetch hook)', () => {
  const makeCategory = (id: string, name: string): Category => ({
    id,
    name,
    description: '',
    collapsed: false,
    autoClassifyActive: false,
    createdAt: 1,
    updatedAt: 1,
  });

  const makeSession = (id: string, categoryId: string | null): Session => ({
    id, name: id, model: '', systemPrompt: '', categoryId, pinned: false, createdAt: 1, updatedAt: 1,
  });

  /** Renders the hook with a seeded list and waits for the mount fetch to land. */
  const renderCategories = async (seed: Category[]) => {
    mocks.getCategories.mockResolvedValue(seed);
    const rendered = renderHook(() => useCategories());
    await act(async () => {
      await flushPromises();
    });
    return rendered;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sessionState.activeSessionId = null;
    mocks.sessionState.pendingSessionId = null;
    mocks.pendingResponses = new Map();
    installChannel();
  });

  it('loads on mount — categories + isLoading settle after the read', async () => {
    const { result } = await renderCategories([makeCategory('c1', 'Work'), makeCategory('c2', 'Home')]);

    expect(mocks.getCategories).toHaveBeenCalledTimes(1);
    expect(result.current.categories.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(result.current.isLoading).toBe(false);
  });

  it('mount-load failure → console.error, empty categories, no longer loading', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.getCategories.mockRejectedValue(new Error('ipc down'));
    const { result } = renderHook(() => useCategories());
    await act(async () => {
      await flushPromises();
    });

    expect(result.current.categories).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    expect(spy).toHaveBeenCalledWith('Failed to load categories from main process:', expect.any(Error));
    spy.mockRestore();
  });

  it('data:changed (categories) re-reads; another domain does not', async () => {
    const { result } = await renderCategories([makeCategory('c1', 'Work')]);

    await act(async () => {
      emitDataChanged({ domain: 'settings' });
      await flushPromises();
    });
    expect(mocks.getCategories).toHaveBeenCalledTimes(1); // wrong domain — ignored

    await emitCategories([makeCategory('c1', 'Work'), makeCategory('c2', 'Home')]);
    expect(mocks.getCategories).toHaveBeenCalledTimes(2);
    expect(result.current.categories.map((c) => c.id)).toEqual(['c1', 'c2']);
  });

  it('a failed re-read keeps the previous value — it never blanks a populated view', async () => {
    const before = [makeCategory('c1', 'Work')];
    const { result } = await renderCategories(before);
    mocks.getCategories.mockRejectedValueOnce(new Error('ipc down'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await act(async () => {
      emitDataChanged({ domain: 'categories' });
      await flushPromises();
    });

    expect(result.current.categories).toEqual(before);
    spy.mockRestore();
  });

  it('createCategory returns the new row and patches NOTHING locally — the broadcast re-read brings it in', async () => {
    const created = makeCategory('c-new', 'New');
    const { result } = await renderCategories([]);
    mocks.createCategory.mockResolvedValueOnce(created);

    let outcome: Category | undefined;
    await act(async () => {
      outcome = await result.current.createCategory('New');
    });

    expect(mocks.createCategory).toHaveBeenCalledWith('New');
    expect(outcome).toEqual(created);
    // No optimistic append — the state still holds the last read.
    expect(result.current.categories).toEqual([]);

    await emitCategories([created]);
    expect(result.current.categories.map((c) => c.id)).toEqual(['c-new']);
  });

  it('createCategory propagates a db rejection and leaves the state untouched', async () => {
    const existing = makeCategory('c1', 'Work');
    const { result } = await renderCategories([existing]);
    mocks.createCategory.mockRejectedValueOnce(new Error('db down'));

    await expect(
      act(async () => {
        await result.current.createCategory('X');
      })
    ).rejects.toThrow('db down');
    // the failed create must not append anything
    expect(result.current.categories).toEqual([existing]);
  });

  it('renameCategory calls IPC and leaves the state to the broadcast re-read', async () => {
    const before = makeCategory('c1', 'Work');
    const other = makeCategory('c2', 'Home');
    const { result } = await renderCategories([before, other]);
    mocks.renameCategory.mockResolvedValueOnce(undefined);

    await act(async () => {
      await result.current.renameCategory('c1', 'Work 2');
    });

    expect(mocks.renameCategory).toHaveBeenCalledWith('c1', 'Work 2');
    // No local patch — the state still holds the pre-rename row.
    expect(result.current.categories[0]).toBe(before);

    const renamed = { ...before, name: 'Work 2', updatedAt: 2 };
    await emitCategories([renamed, other]);
    expect(result.current.categories[0]).toMatchObject({ id: 'c1', name: 'Work 2' });
    expect(result.current.categories[0]).not.toBe(before); // new object from the re-read
  });

  it('renameCategory propagates a db rejection', async () => {
    const { result } = await renderCategories([makeCategory('c1', 'Work')]);
    mocks.renameCategory.mockRejectedValueOnce(new Error('db down'));

    await expect(
      act(async () => {
        await result.current.renameCategory('c1', 'Nope');
      })
    ).rejects.toThrow('db down');
  });

  it("deleteCategory('only') removes the category; sessions survive unassigned (DB FK) — no abort, no purge", async () => {
    const c1 = makeCategory('c1', 'Work');
    const c2 = makeCategory('c2', 'Home');
    const { result } = await renderCategories([c1, c2]);
    mocks.getAllSessions.mockResolvedValue([
      makeSession('s1', 'c1'),
      makeSession('s2', 'c1'),
      makeSession('s3', null),
    ]);
    mocks.deleteCategory.mockResolvedValueOnce(undefined);

    await act(async () => {
      await result.current.deleteCategory('c1', 'only');
    });

    expect(mocks.deleteCategory).toHaveBeenCalledWith('c1', 'only');
    // No local patch — the row leaves the view only when the broadcast re-read lands.
    expect(result.current.categories.map((c) => c.id)).toEqual(['c1', 'c2']);
    // 'only' mode: the sessions survive (the DB unassigns them via FK) — nothing
    // is aborted and the navigation cursor is untouched.
    expect(mocks.abortSession).not.toHaveBeenCalled();
    expect(mocks.sessionState.activeSessionId).toBeNull();
    expect(mocks.sessionState.pendingSessionId).toBeNull();

    await emitCategories([c2]);
    expect(result.current.categories.map((c) => c.id)).toEqual(['c2']);
  });

  it("deleteCategory('with-sessions') purges the category's sessions, aborts in-flight chats BEFORE the DB delete", async () => {
    const c1 = makeCategory('c1', 'Work');
    const c2 = makeCategory('c2', 'Home');
    const { result } = await renderCategories([c1, c2]);
    mocks.getAllSessions.mockResolvedValue([
      makeSession('s1', 'c1'),
      makeSession('s2', 'c2'),
    ]);
    mocks.deleteCategory.mockResolvedValueOnce(undefined);
    mocks.sessionState.activeSessionId = 's1'; // the active session is deleted → purge clears the cursor

    await act(async () => {
      await result.current.deleteCategory('c1', 'with-sessions');
    });

    expect(mocks.deleteCategory).toHaveBeenCalledWith('c1', 'with-sessions');
    // only the category's session is aborted — the other category's survives
    expect(mocks.abortSession).toHaveBeenCalledWith('s1');
    expect(mocks.abortSession).not.toHaveBeenCalledWith('s2');
    // abort-before-DB-delete contract (same as useSessions.deleteSession)
    expect(mocks.abortSession.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.deleteCategory.mock.invocationCallOrder[0],
    );
    // purgeNavigation cleared the active cursor (s1 was active); list removal
    // rides the broadcast, not a local patch.
    expect(mocks.sessionState.activeSessionId).toBeNull();
  });

  it("deleteCategory('with-sessions') on an empty category no-ops the purge and still deletes", async () => {
    const { result } = await renderCategories([makeCategory('c1', 'Work')]);
    mocks.getAllSessions.mockResolvedValue([]);
    mocks.deleteCategory.mockResolvedValueOnce(undefined);

    await act(async () => {
      await result.current.deleteCategory('c1', 'with-sessions');
    });

    expect(mocks.deleteCategory).toHaveBeenCalledWith('c1', 'with-sessions');
    expect(mocks.abortSession).not.toHaveBeenCalled();
    await emitCategories([]);
    expect(result.current.categories).toEqual([]);
  });

  it('reorderCategories calls IPC; the broadcast re-read rewrites the order', async () => {
    const a = makeCategory('a', 'A');
    const b = makeCategory('b', 'B');
    const c = makeCategory('c', 'C');
    const { result } = await renderCategories([a, b, c]);
    mocks.reorderCategories.mockResolvedValueOnce(undefined);

    await act(async () => {
      await result.current.reorderCategories(['c', 'a', 'b']);
    });

    expect(mocks.reorderCategories).toHaveBeenCalledWith(['c', 'a', 'b']);
    expect(result.current.categories.map((x) => x.id)).toEqual(['a', 'b', 'c']); // no local patch

    await emitCategories([c, a, b]);
    expect(result.current.categories.map((x) => x.id)).toEqual(['c', 'a', 'b']);
  });

  it('setCategoryCollapsed calls IPC; the broadcast re-read maps the flag; rejection propagates', async () => {
    const work = makeCategory('c1', 'Work');
    const home = makeCategory('c2', 'Home');
    const { result } = await renderCategories([work, home]);
    mocks.setCategoryCollapsed.mockResolvedValueOnce(undefined);

    await act(async () => {
      await result.current.setCategoryCollapsed('c1', true);
    });

    expect(mocks.setCategoryCollapsed).toHaveBeenCalledWith('c1', true);
    expect(result.current.categories[0]).toBe(work); // no local patch

    const collapsed = { ...work, collapsed: true };
    await emitCategories([collapsed, home]);
    expect(result.current.categories[0]).toMatchObject({ id: 'c1', collapsed: true });
    expect(result.current.categories[1]).toBe(home); // other rows from the same re-read

    mocks.setCategoryCollapsed.mockRejectedValueOnce(new Error('db down'));
    await expect(
      act(async () => {
        await result.current.setCategoryCollapsed('c2', true);
      })
    ).rejects.toThrow('db down');
  });

  it('setAllCategoriesCollapsed only updates categories whose state differs; rejection propagates', async () => {
    const work = makeCategory('c1', 'Work');
    const home = { ...makeCategory('c2', 'Home'), collapsed: true };
    const { result } = await renderCategories([work, home]);
    mocks.setCategoryCollapsed.mockResolvedValue(undefined);

    await act(async () => {
      await result.current.setAllCategoriesCollapsed([work, home], true);
    });
    expect(mocks.setCategoryCollapsed).toHaveBeenCalledTimes(1);
    expect(mocks.setCategoryCollapsed).toHaveBeenCalledWith('c1', true);

    mocks.setCategoryCollapsed.mockClear();
    mocks.setCategoryCollapsed.mockRejectedValueOnce(new Error('db down'));
    await expect(
      act(async () => {
        await result.current.setAllCategoriesCollapsed([work, home], false);
      })
    ).rejects.toThrow('db down');
    expect(mocks.setCategoryCollapsed).toHaveBeenCalledWith('c2', false);
  });

  it('setCategoryContent calls IPC with the content; the broadcast re-read replaces the row; rejection propagates', async () => {
    const before = makeCategory('c1', 'Work');
    const { result } = await renderCategories([before]);
    mocks.setCategoryContent.mockResolvedValueOnce(undefined);

    await act(async () => {
      await result.current.setCategoryContent('c1', { name: 'Work', description: 'client emails', active: true });
    });

    expect(mocks.setCategoryContent).toHaveBeenCalledWith('c1', { name: 'Work', description: 'client emails', active: true });
    expect(result.current.categories[0]).toBe(before); // no local patch

    const updated = { ...before, description: 'client emails', autoClassifyActive: true };
    await emitCategories([updated]);
    expect(result.current.categories[0]).toEqual(updated);

    mocks.setCategoryContent.mockRejectedValueOnce(new Error('cap reached'));
    await expect(
      act(async () => {
        await result.current.setCategoryContent('c1', { name: 'Work', description: '', active: true });
      })
    ).rejects.toThrow('cap reached');
  });

  it('classifyAll returns the summary and propagates rejection (the session list refetches via the main broadcast)', async () => {
    const { result } = await renderCategories([]);
    mocks.classifyAll.mockResolvedValueOnce({ checked: 5, assigned: 2 });

    let outcome: { checked: number; assigned: number } | undefined;
    await act(async () => {
      outcome = await result.current.classifyAll(5);
    });

    expect(mocks.classifyAll).toHaveBeenCalledWith(5);
    expect(outcome).toEqual({ checked: 5, assigned: 2 });

    mocks.classifyAll.mockRejectedValueOnce(new Error('db down'));
    await expect(
      act(async () => {
        await result.current.classifyAll(undefined);
      })
    ).rejects.toThrow('db down');
  });

  describe('expandCategoryIfCollapsed (non-React, on-demand read)', () => {
    it('expands a collapsed category', async () => {
      const collapsed = { ...makeCategory('c1', 'Work'), collapsed: true };
      mocks.getCategories.mockResolvedValue([collapsed]);
      mocks.setCategoryCollapsed.mockResolvedValueOnce(undefined);

      expandCategoryIfCollapsed('c1');
      await flushPromises();

      expect(mocks.setCategoryCollapsed).toHaveBeenCalledWith('c1', false);
    });

    it('no-ops for an already-expanded category', async () => {
      mocks.getCategories.mockResolvedValue([makeCategory('c1', 'Work')]);

      expandCategoryIfCollapsed('c1');
      await flushPromises();

      expect(mocks.setCategoryCollapsed).not.toHaveBeenCalled();
    });

    it('no-ops for an unknown id', async () => {
      mocks.getCategories.mockResolvedValue([makeCategory('c2', 'Home')]);

      expandCategoryIfCollapsed('c1');
      await flushPromises();

      expect(mocks.setCategoryCollapsed).not.toHaveBeenCalled();
    });

    it('logs rather than throws when the read rejects', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      mocks.getCategories.mockRejectedValueOnce(new Error('ipc down'));

      expandCategoryIfCollapsed('c1');
      await flushPromises();

      expect(spy).toHaveBeenCalledWith('Failed to auto-expand category:', expect.any(Error));
      spy.mockRestore();
    });
  });
});
