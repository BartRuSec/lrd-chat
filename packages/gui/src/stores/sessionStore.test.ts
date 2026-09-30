import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSessionStore } from './sessionStore';
import type { Session, Message } from '../types';

// ChatStore is a dependency of deleteSession (abort-before-DB) and
// recoverInterruptedGenerations (refresh active window). Mocked so we can
// assert those contracts deterministically.
const { mockAbortSession, mockLoadMessages, mockChatGetState, mockChatSetState } = vi.hoisted(() => ({
  mockAbortSession: vi.fn(),
  mockLoadMessages: vi.fn(),
  // A `vi.fn()` (not a plain arrow function) so individual tests can override
  // its return value — e.g. to seed `pendingResponses` for the
  // switchSession-clears-it test below. Defaults to an empty Map so every
  // other test's `.has(id)` checks stay independent (no shared mutable
  // state across tests unless a test explicitly opts in).
  mockChatGetState: vi.fn(),
  mockChatSetState: vi.fn(),
}));

vi.mock('../stores/chatStore', () => ({
  useChatStore: {
    getState: mockChatGetState,
    setState: mockChatSetState,
  },
}));

// Persistent default (survives `vi.clearAllMocks()`, which clears calls/
// results but not the implementation) — a fresh empty Map per test file run.
// Individual tests override it with `mockChatGetState.mockReturnValueOnce(...)`
// when they need to seed `pendingResponses`.
mockChatGetState.mockReturnValue({
  abortSession: mockAbortSession,
  pendingResponses: new Map(),
  loadMessages: mockLoadMessages,
});

vi.mock('../db/client', () => ({
  getAllSessions: vi.fn(() => Promise.resolve([])),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createSession: vi.fn((session: any) => Promise.resolve({ ...session, createdAt: Date.now(), updatedAt: Date.now() })),
  deleteSession: vi.fn(() => Promise.resolve()),
  renameSession: vi.fn(() => Promise.resolve()),
  reorderSessions: vi.fn(() => Promise.resolve()),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getMessages: vi.fn(() => Promise.resolve([] as any[])),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addMessage: vi.fn((message: any) => Promise.resolve(message)),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  setSessionCategory: vi.fn((sessionId: any, categoryId: any) =>
    Promise.resolve({ id: sessionId, name: 'x', model: 'm1', systemPrompt: '', categoryId, createdAt: 1, updatedAt: 1 }),
  ),
}));

describe('Session Store', () => {
  beforeEach(async () => {
    await act(async () => {
      useSessionStore.getState().loadSessions();
    });
  });

  it('should load sessions from DB', async () => {
    const { result } = renderHook(() => useSessionStore());
    expect(result.current.sessions).toEqual([]);
  });

  it('should create a session', async () => {
    let session: Session | undefined;
    await act(async () => {
      session = await useSessionStore.getState().createSession('Test', 'model1');
    });

    expect(session?.name).toBe('Test');
    expect(session?.model).toBe('model1');
    // NOTE: createSession no longer auto-sets activeSessionId (deferred creation)
    expect(useSessionStore.getState().activeSessionId).toBeNull();
  });

  it('should delete a session', async () => {
    const { result: state } = renderHook(() => useSessionStore());
    let sessionId: string;

    await act(async () => {
      sessionId = (await state.current.createSession('To Delete', 'model1')).id;
    });

    await act(async () => {
      await state.current.deleteSession(sessionId);
    });

    expect(state.current.sessions).toHaveLength(0);
    expect(state.current.activeSessionId).toBeNull();
  });

  it('should rename a session', async () => {
    const { result: state } = renderHook(() => useSessionStore());
    let sessionId: string;

    await act(async () => {
      sessionId = (await state.current.createSession('Old Name', 'model1')).id;
    });

    await act(async () => {
      await state.current.renameSession(sessionId, 'New Name');
    });

    const session = state.current.sessions.find((s) => s.id === sessionId);
    expect(session?.name).toBe('New Name');
  });

  it('should switch active session', async () => {
    const { result: state } = renderHook(() => useSessionStore());
    let s1Id = '';
    let s2Id = '';

    await act(async () => {
      s1Id = (await state.current.createSession('Session 1', 'model1')).id;
    });
    await act(async () => {
      s2Id = (await state.current.createSession('Session 2', 'model2')).id;
    });

    expect(state.current.activeSessionId).toBeNull();

    await act(async () => {
      state.current.switchSession(s1Id);
    });

    expect(state.current.activeSessionId).toBe(s1Id);

    await act(async () => {
      state.current.switchSession(s2Id);
    });

    expect(state.current.activeSessionId).toBe(s2Id);
  });
});

describe('Pending Session Detection', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    // Reset getAllSessions mock to default (return [])
    const { getAllSessions } = await import('../db/client');
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await act(async () => {
      // Reset Zustand state to ensure clean slate
      useSessionStore.setState({
        sessions: [],
        activeSessionId: null,
        pendingSessionId: null,
        isLoading: false,
      });
      useSessionStore.getState().loadSessions();
    });
  });

  it('should detect orphan "New Chat" sessions on loadSessions', async () => {
    const { getAllSessions } = await import('../db/client');
    const mockSession: Session = {
      id: 'orphan-1',
      name: 'New Chat',
      model: '',
      systemPrompt: '', categoryId: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([mockSession]);

    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });

    expect(useSessionStore.getState().pendingSessionId).toBe('orphan-1');
  });

  // Both creation paths ("+" button and deferred first-message) now name a
  // session "New Chat #N" — orphan detection must recognize the numbered
  // form too, not just the bare "New Chat" string.
  it('should detect an orphan numbered "New Chat #N" session on loadSessions', async () => {
    const { getAllSessions } = await import('../db/client');
    const mockSession: Session = {
      id: 'orphan-2',
      name: 'New Chat #3',
      model: '',
      systemPrompt: '', categoryId: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([mockSession]);

    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });

    expect(useSessionStore.getState().pendingSessionId).toBe('orphan-2');
  });

  it('should NOT detect "New Chat" if it is the active session', async () => {
    const { getAllSessions } = await import('../db/client');
    const activeSession: Session = {
      id: 'active-1',
      name: 'New Chat',
      model: '',
      systemPrompt: '', categoryId: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([activeSession]);

    // Set activeSessionId first
    await act(async () => {
      useSessionStore.getState().switchSession('active-1');
    });

    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });

    expect(useSessionStore.getState().pendingSessionId).toBeNull();
  });

  it('should preserve existing pendingSessionId if not null', async () => {
    const { getAllSessions } = await import('../db/client');
    const existingPending = 'existing-pending';
    await act(async () => {
      useSessionStore.getState().setPendingSessionId(existingPending);
    });

    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });

    expect(useSessionStore.getState().pendingSessionId).toBe(existingPending);
  });

  it('should clear pendingSessionId when renaming pending session', async () => {
    let pendingSession: Session | undefined;
    await act(async () => {
      pendingSession = await useSessionStore.getState().createSession('New Chat', '');
    });
    expect(pendingSession).toBeDefined();
    await act(async () => {
      useSessionStore.getState().setPendingSessionId(pendingSession?.id ?? '');
    });

    await act(async () => {
      await useSessionStore.getState().renameSession(pendingSession?.id ?? '', 'My Chat');
    });

    expect(useSessionStore.getState().pendingSessionId).toBeNull();
    const session = useSessionStore.getState().sessions.find((s) => s.id === pendingSession?.id);
    expect(session?.name).toBe('My Chat');
  });

  it('should clear pendingSessionId when deleting pending session', async () => {
    let pendingSession: Session | undefined;
    await act(async () => {
      pendingSession = await useSessionStore.getState().createSession('New Chat', '');
    });
    expect(pendingSession).toBeDefined();
    await act(async () => {
      useSessionStore.getState().setPendingSessionId(pendingSession?.id ?? '');
    });

    await act(async () => {
      await useSessionStore.getState().deleteSession(pendingSession?.id ?? '');
    });

    expect(useSessionStore.getState().pendingSessionId).toBeNull();
    expect(useSessionStore.getState().sessions).toHaveLength(0);
  });

  it('promotePendingToActive should set activeSessionId and clear pendingSessionId', async () => {
    let session: Session | undefined;
    await act(async () => {
      session = await useSessionStore.getState().createSession('New Chat', '');
    });
    expect(session).toBeDefined();
    await act(async () => {
      useSessionStore.getState().setPendingSessionId(session?.id ?? '');
    });

    await act(async () => {
      useSessionStore.getState().promotePendingToActive();
    });

    expect(useSessionStore.getState().activeSessionId).toBe(session?.id ?? '');
    expect(useSessionStore.getState().pendingSessionId).toBeNull();
  });

  it('createSession should NOT set activeSessionId (deferred)', async () => {
    // Reset state to clean slate
    await act(async () => {
      useSessionStore.setState({ activeSessionId: null, sessions: [], pendingSessionId: null });
    });

    await act(async () => {
      await useSessionStore.getState().createSession('New Chat', '');
    });

    // activeSessionId should remain null (or unchanged)
    expect(useSessionStore.getState().activeSessionId).toBeNull();
  });

  it('setPendingSessionId should set the pending session ID', async () => {
    await act(async () => {
      useSessionStore.getState().setPendingSessionId('test-pending');
    });

    expect(useSessionStore.getState().pendingSessionId).toBe('test-pending');

    await act(async () => {
      useSessionStore.getState().setPendingSessionId(null);
    });

    expect(useSessionStore.getState().pendingSessionId).toBeNull();
  });

  it('switchSession should preserve pendingSessionId', async () => {
    await act(async () => {
      useSessionStore.getState().setPendingSessionId('pending-1');
    });

    await act(async () => {
      useSessionStore.getState().switchSession('some-session');
    });

    expect(useSessionStore.getState().pendingSessionId).toBe('pending-1');
    expect(useSessionStore.getState().activeSessionId).toBe('some-session');
  });

  it('switchSession clears the target session\'s pendingResponses entry (viewing dismisses the green dot)', async () => {
    mockChatSetState.mockClear(); // isolate from switchSession calls in earlier tests of this describe
    mockChatGetState.mockReturnValueOnce({
      abortSession: mockAbortSession,
      pendingResponses: new Map([['some-session', { messageId: 'm1', createdAt: Date.now() }]]),
      loadMessages: mockLoadMessages,
    });

    await act(async () => {
      useSessionStore.getState().switchSession('some-session');
    });

    expect(mockChatSetState).toHaveBeenCalledTimes(1);
    const [update] = mockChatSetState.mock.calls[0];
    expect(update.pendingResponses.has('some-session')).toBe(false);
  });

  it('switchSession is a no-op on pendingResponses when the target has no pending entry', async () => {
    mockChatSetState.mockClear(); // isolate from switchSession calls in earlier tests of this describe
    await act(async () => {
      useSessionStore.getState().switchSession('some-other-session');
    });

    expect(mockChatSetState).not.toHaveBeenCalled();
  });

  it('deleteSession removes session synchronously without DB refresh', async () => {
    const { getAllSessions } = await import('../db/client');
    const mockSession: Session = {
      id: 'refresh-test-1',
      name: 'Refresh Test',
      model: 'model1',
      systemPrompt: '', categoryId: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    // Mock getAllSessions to return a session with the same ID (simulating stale DB data)
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([mockSession]);

    // Create the session in the store
    await act(async () => {
      await useSessionStore.getState().createSession('Refresh Test', 'model1');
    });

    const stateBefore = useSessionStore.getState();
    const sessionId = stateBefore.sessions[0].id;

    // Reset mock call history to isolate this test
    (getAllSessions as ReturnType<typeof vi.fn>).mockClear();

    // Delete the session
    await act(async () => {
      await useSessionStore.getState().deleteSession(sessionId);
    });

    // Verify the session is removed from state (synchronous set, not DB refresh)
    expect(useSessionStore.getState().sessions).toHaveLength(0);
    // Verify getAllSessions was NOT called (DB refresh removed)
    expect(getAllSessions).not.toHaveBeenCalled();
  });

  it('deleteSession sets activeSessionId to null when deleting active session', async () => {
    let sessionId = '';
    await act(async () => {
      sessionId = (await useSessionStore.getState().createSession('Active Session', 'model1')).id;
    });

    // Set as active
    await act(async () => {
      useSessionStore.getState().switchSession(sessionId);
    });
    expect(useSessionStore.getState().activeSessionId).toBe(sessionId);

    // Delete the active session
    await act(async () => {
      await useSessionStore.getState().deleteSession(sessionId);
    });

    expect(useSessionStore.getState().activeSessionId).toBeNull();
  });
});

describe('Session Recovery Edge Cases', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    // Reset getAllSessions mock to default (return [])
    const { getAllSessions } = await import('../db/client');
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await act(async () => {
      useSessionStore.setState({
        sessions: [],
        activeSessionId: null,
        pendingSessionId: null,
        isLoading: false,
      });
      useSessionStore.getState().loadSessions();
    });
  });

  it('should recover renamed sessions on loadSessions', async () => {
    const { getAllSessions } = await import('../db/client');
    const renamedSession: Session = {
      id: 'renamed-1',
      name: 'How to bake a cake',
      model: '',
      systemPrompt: '', categoryId: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([renamedSession]);

    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });

    // Renamed session should be in the sessions list
    expect(useSessionStore.getState().sessions).toHaveLength(1);
    expect(useSessionStore.getState().sessions[0].name).toBe('How to bake a cake');
    // Should NOT be treated as pending (no orphan detection for renamed sessions)
    expect(useSessionStore.getState().pendingSessionId).toBeNull();
  });

  it('should recover session with activeSessionId preserved', async () => {
    const { getAllSessions } = await import('../db/client');
    const session: Session = {
      id: 'active-1',
      name: 'Active Session',
      model: '',
      systemPrompt: '', categoryId: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([session]);

    // Set activeSessionId before loadSessions (simulates reload with active session)
    await act(async () => {
      useSessionStore.getState().switchSession('active-1');
    });

    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });

    expect(useSessionStore.getState().activeSessionId).toBe('active-1');
    expect(useSessionStore.getState().sessions).toHaveLength(1);
  });

  it('should detect orphan "New Chat" while keeping normal sessions', async () => {
    const { getAllSessions } = await import('../db/client');
    const sessions: Session[] = [
      { id: 'orphan-1', name: 'New Chat', model: '', systemPrompt: '', categoryId: null, createdAt: Date.now(), updatedAt: Date.now() },
      { id: 'normal-1', name: 'My Chat', model: '', systemPrompt: '', categoryId: null, createdAt: Date.now(), updatedAt: Date.now() },
    ];
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue(sessions);

    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });

    expect(useSessionStore.getState().sessions).toHaveLength(2);
    expect(useSessionStore.getState().pendingSessionId).toBe('orphan-1');
  });
});

describe('createSession numbering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('persists a "New Chat #N" name when a number is given', async () => {
    const { createSession } = await import('../db/client');
    await act(async () => {
      await useSessionStore.getState().createSession('New Chat', '', '', 3);
    });
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ name: 'New Chat #3' }));
  });

  // Every real call site (the "+" button and deferred first-message creation,
  // see chatStore.sendMessage) always passes a number via `nextNewChatNumber`
  // now, so both produce "New Chat #N" — this only covers the primitive's own
  // fallback for a caller that omits the number.
  it('keeps the bare name when no number is given', async () => {
    const { createSession } = await import('../db/client');
    await act(async () => {
      await useSessionStore.getState().createSession('New Chat', '');
    });
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ name: 'New Chat' }));
  });
});


describe('reorderSessions', () => {
  const makeSession = (id: string, name: string): Session => ({
    id,
    name,
    model: 'm1',
    systemPrompt: '', categoryId: null,
    createdAt: 1,
    updatedAt: 1,
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const { reorderSessions } = await import('../db/client');
    (reorderSessions as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    await act(async () => {
      useSessionStore.setState({
        sessions: [makeSession('a', 'A'), makeSession('b', 'B'), makeSession('c', 'C')],
        activeSessionId: null,
        pendingSessionId: null,
        isLoading: false,
      });
    });
  });

  it('persists the id list and reorders local sessions to match', async () => {
    const { reorderSessions } = await import('../db/client');

    await act(async () => {
      await useSessionStore.getState().reorderSessions(['c', 'b', 'a']);
    });

    expect(reorderSessions).toHaveBeenCalledWith(['c', 'b', 'a']);
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(['c', 'b', 'a']);
  });

  it('keeps a session absent from the id list (the hidden pending) on top', async () => {
    await act(async () => {
      useSessionStore.setState({
        sessions: [
          makeSession('pending', 'New Chat'),
          makeSession('a', 'A'),
          makeSession('b', 'B'),
          makeSession('c', 'C'),
        ],
      });
    });

    await act(async () => {
      await useSessionStore.getState().reorderSessions(['a', 'c', 'b']);
    });

    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(['pending', 'a', 'c', 'b']);
  });

  it('re-throws when the db call rejects and leaves sessions in the original order', async () => {
    const { reorderSessions } = await import('../db/client');
    (reorderSessions as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));

    await expect(
      act(async () => {
        await useSessionStore.getState().reorderSessions(['c', 'a', 'b']);
      })
    ).rejects.toThrow('boom');

    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(['a', 'b', 'c']);
  });
});
describe('deleteSession abort contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('aborts any in-flight generation before the DB delete', async () => {
    let sessionId = '';
    await act(async () => {
      sessionId = (await useSessionStore.getState().createSession('Active', 'm1')).id;
    });

    await act(async () => {
      await useSessionStore.getState().deleteSession(sessionId);
    });

    const { deleteSession } = await import('../db/client');
    expect(mockAbortSession).toHaveBeenCalledWith(sessionId);
    expect(deleteSession).toHaveBeenCalledWith(sessionId);
    // abort must precede the DB delete
    expect(mockAbortSession.mock.invocationCallOrder[0]).toBeLessThan(
      (deleteSession as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]
    );
  });
});

describe('recoverInterruptedGenerations', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { getAllSessions } = await import('../db/client');
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await act(async () => {
      useSessionStore.setState({
        sessions: [],
        activeSessionId: null,
        pendingSessionId: null,
        isLoading: false,
      });
      useSessionStore.getState().loadSessions();
    });
  });

  it('marks a session whose last persisted message is a user message', async () => {
    const { getAllSessions, getMessages, addMessage } = await import('../db/client');
    const session: Session = { id: 's-int', name: 'Int', model: '', systemPrompt: '', categoryId: null, createdAt: 1, updatedAt: 1 };
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([session]);
    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });
    (getMessages as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'm1', sessionId: 's-int', role: 'user', content: 'hi', createdAt: 1 },
    ]);

    await act(async () => {
      await useSessionStore.getState().recoverInterruptedGenerations();
    });

    expect(addMessage).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's-int', role: 'system', content: '⏹ Generation stopped' })
    );
  });

  it('does NOT mark a session whose last message is an assistant message', async () => {
    const { getAllSessions, getMessages, addMessage } = await import('../db/client');
    const session: Session = { id: 's-ok', name: 'Ok', model: '', systemPrompt: '', categoryId: null, createdAt: 1, updatedAt: 1 };
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([session]);
    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });
    (getMessages as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'm1', sessionId: 's-ok', role: 'user', content: 'hi', createdAt: 1 },
      { id: 'm2', sessionId: 's-ok', role: 'assistant', content: 'hello', createdAt: 2 },
    ]);

    await act(async () => {
      await useSessionStore.getState().recoverInterruptedGenerations();
    });

    expect(addMessage).not.toHaveBeenCalled();
  });

  it('does NOT mark an empty session', async () => {
    const { getAllSessions, getMessages, addMessage } = await import('../db/client');
    const session: Session = { id: 's-empty', name: 'Empty', model: '', systemPrompt: '', categoryId: null, createdAt: 1, updatedAt: 1 };
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([session]);
    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });
    (getMessages as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    await act(async () => {
      await useSessionStore.getState().recoverInterruptedGenerations();
    });

    expect(addMessage).not.toHaveBeenCalled();
  });

  it('is idempotent: does NOT re-mark a session already ending in a system marker', async () => {
    const { getAllSessions, getMessages, addMessage } = await import('../db/client');
    const session: Session = { id: 's-idem', name: 'Idem', model: '', systemPrompt: '', categoryId: null, createdAt: 1, updatedAt: 1 };
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([session]);
    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });
    (getMessages as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'm1', sessionId: 's-idem', role: 'user', content: 'hi', createdAt: 1 },
      { id: 'm2', sessionId: 's-idem', role: 'system', content: '⏹ Generation stopped', createdAt: 2 },
    ]);

    await act(async () => {
      await useSessionStore.getState().recoverInterruptedGenerations();
    });

    expect(addMessage).not.toHaveBeenCalled();
  });

  it('is per-session isolated: one corrupt session does not block the others', async () => {
    const { getAllSessions, getMessages, addMessage } = await import('../db/client');
    const bad: Session = { id: 's-bad', name: 'Bad', model: '', systemPrompt: '', categoryId: null, createdAt: 1, updatedAt: 1 };
    const good: Session = { id: 's-good', name: 'Good', model: '', systemPrompt: '', categoryId: null, createdAt: 1, updatedAt: 1 };
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([bad, good]);
    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });
    (getMessages as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error('corrupt'))
      .mockResolvedValueOnce([
        { id: 'm1', sessionId: 's-good', role: 'user', content: 'hi', createdAt: 1 },
      ]);

    await act(async () => {
      await useSessionStore.getState().recoverInterruptedGenerations();
    });

    // The good session is still marked despite the bad one failing.
    expect(addMessage).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's-good', role: 'system', content: '⏹ Generation stopped' })
    );
  });

  it('refreshes the open chat window when the active session is marked', async () => {
    const { getAllSessions, getMessages } = await import('../db/client');
    const session: Session = { id: 's-active', name: 'Active', model: '', systemPrompt: '', categoryId: null, createdAt: 1, updatedAt: 1 };
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([session]);
    await act(async () => {
      await useSessionStore.getState().loadSessions();
      useSessionStore.getState().switchSession('s-active');
    });
    (getMessages as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'm1', sessionId: 's-active', role: 'user', content: 'hi', createdAt: 1 },
    ]);

    await act(async () => {
      await useSessionStore.getState().recoverInterruptedGenerations();
    });

    expect(mockLoadMessages).toHaveBeenCalledWith('s-active');
  });
});

describe('recoverInterruptedGenerations concurrency (R-1 regression)', () => {
  // Copy-semantics db mock — mirrors REAL IPC semantics (Critic W-1):
  // getMessages returns a FRESH deserialized copy (.slice(), never the live
  // array) and addMessage is an async round-trip (small delay). The mock
  // E2E db instead returns the live _messages[sessionId] reference and
  // mutates it synchronously, so it is structurally blind to this race and
  // must NOT be cited as coverage for it.
  // Pre-fix, the concurrent case below double-writes; post-fix (single-flight
  // coalescing) it writes exactly once.
  const IPC_DELAY_MS = 5;
  const STOP_MARKER = '⏹ Generation stopped';

  // Installs the copy-semantics implementation on the mocked db module for a
  // single interrupted session (last message = user) and returns a getter
  // that counts the STOP markers persisted so far.
  const installCopySemanticsDb = async (sessionId: string): Promise<() => number> => {
    const { getAllSessions, getMessages, addMessage } = await import('../db/client');
    const session: Session = { id: sessionId, name: 'Race', model: '', systemPrompt: '', categoryId: null, createdAt: 1, updatedAt: 1 };
    const interrupted: Message[] = [
      { id: 'm1', sessionId, role: 'user', content: 'hi', createdAt: 1 },
    ];
    let stored: Message[] = interrupted;
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([session]);
    (getMessages as ReturnType<typeof vi.fn>).mockImplementation(async (id?: string) => {
      await new Promise((resolve) => setTimeout(resolve, IPC_DELAY_MS)); // IPC round-trip latency
      return stored.filter((m) => m.sessionId === (id ?? '')).slice(); // fresh deserialized copy
    });
    (addMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (message: { id: string; sessionId: string; role: 'user' | 'assistant' | 'system'; content: string }) => {
        await new Promise((resolve) => setTimeout(resolve, IPC_DELAY_MS)); // IPC round-trip latency
        const persisted: Message = { ...message, createdAt: Date.now() };
        stored = [...stored, persisted];
        return persisted;
      }
    );
    return () => stored.filter((m) => m.role === 'system' && m.content === STOP_MARKER).length;
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const { getAllSessions } = await import('../db/client');
    (getAllSessions as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await act(async () => {
      useSessionStore.setState({
        sessions: [],
        activeSessionId: null,
        pendingSessionId: null,
        isLoading: false,
      });
      useSessionStore.getState().loadSessions();
    });
  });

  it('persists EXACTLY ONE stop marker when invoked concurrently twice (StrictMode double-mount, copy semantics)', async () => {
    const countMarkers = await installCopySemanticsDb('s-race');
    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });

    // Two concurrent chains with NO await between the invocations — the
    // StrictMode dev double-mount shape (App mount effect runs twice before
    // either recovery chain completes).
    await act(async () => {
      await Promise.all([
        useSessionStore.getState().recoverInterruptedGenerations(),
        useSessionStore.getState().recoverInterruptedGenerations(),
      ]);
    });

    expect(countMarkers()).toBe(1);
    const { addMessage } = await import('../db/client');
    expect(addMessage).toHaveBeenCalledTimes(1);
    expect(addMessage).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's-race', role: 'system', content: STOP_MARKER })
    );
  });

  it('stays idempotent under copy semantics: two awaited (sequential) runs persist exactly one marker', async () => {
    const countMarkers = await installCopySemanticsDb('s-seq');
    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });

    await act(async () => {
      await useSessionStore.getState().recoverInterruptedGenerations();
    });
    await act(async () => {
      await useSessionStore.getState().recoverInterruptedGenerations();
    });

    expect(countMarkers()).toBe(1);
    const { addMessage } = await import('../db/client');
    expect(addMessage).toHaveBeenCalledTimes(1);
  });
});

describe('setSessionCategory + purgeSessionsFromState', () => {
  const makeSession = (id: string, name: string, categoryId: string | null = null): Session => ({
    id,
    name,
    model: 'm1',
    systemPrompt: '',
    categoryId,
    createdAt: 1,
    updatedAt: 1,
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    await act(async () => {
      useSessionStore.setState({
        sessions: [makeSession('a', 'A'), makeSession('b', 'B')],
        activeSessionId: null,
        pendingSessionId: null,
        isLoading: false,
      });
    });
  });

  it('replaces the matching session with the returned copy; others untouched', async () => {
    const { setSessionCategory } = await import('../db/client');
    const updated = makeSession('a', 'A', 'cat-1');
    (setSessionCategory as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updated);

    await act(async () => {
      await useSessionStore.getState().setSessionCategory('a', 'cat-1');
    });

    expect(setSessionCategory).toHaveBeenCalledWith('a', 'cat-1', undefined);
    expect(useSessionStore.getState().sessions.find((s) => s.id === 'a')).toEqual(updated);
    expect(useSessionStore.getState().sessions.find((s) => s.id === 'b')).toEqual(makeSession('b', 'B'));
  });

  it('unassigns to the top level when categoryId is null', async () => {
    const { setSessionCategory } = await import('../db/client');
    await act(async () => {
      useSessionStore.setState({
        sessions: [makeSession('a', 'A', 'cat-1'), makeSession('b', 'B')],
      });
    });
    (setSessionCategory as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeSession('a', 'A'));

    await act(async () => {
      await useSessionStore.getState().setSessionCategory('a', null);
    });

    expect(setSessionCategory).toHaveBeenCalledWith('a', null, undefined);
    expect(useSessionStore.getState().sessions.find((s) => s.id === 'a')?.categoryId).toBeNull();
  });

  it('repositions at the END of the destination category subsequence (mirrors the DB end-append)', async () => {
    const { setSessionCategory } = await import('../db/client');
    await act(async () => {
      useSessionStore.setState({
        sessions: [
          makeSession('a', 'A'),
          makeSession('c1', 'C1', 'cat-1'),
          makeSession('c2', 'C2', 'cat-1'),
          makeSession('b', 'B'),
        ],
      });
    });
    (setSessionCategory as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeSession('a', 'A', 'cat-1'));

    await act(async () => {
      await useSessionStore.getState().setSessionCategory('a', 'cat-1');
    });

    // 'a' lands AFTER both existing cat-1 members; the others' relative
    // order is preserved.
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(['c1', 'c2', 'a', 'b']);
  });

  it('repositions at the end of the top-level subsequence when unassigning', async () => {
    const { setSessionCategory } = await import('../db/client');
    await act(async () => {
      useSessionStore.setState({
        sessions: [makeSession('a', 'A', 'cat-1'), makeSession('b', 'B'), makeSession('c', 'C')],
      });
    });
    (setSessionCategory as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeSession('a', 'A'));

    await act(async () => {
      await useSessionStore.getState().setSessionCategory('a', null);
    });

    // 'a' appends after 'c' (the last top-level member).
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(['b', 'c', 'a']);
  });

  it('keeps the original index when moving into an EMPTY category (sole member)', async () => {
    const { setSessionCategory } = await import('../db/client');
    (setSessionCategory as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeSession('a', 'A', 'cat-empty'));

    await act(async () => {
      await useSessionStore.getState().setSessionCategory('a', 'cat-empty');
    });

    // No other member of cat-empty exists — position is unchanged, only the
    // categoryId moved.
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(['a', 'b']);
    expect(useSessionStore.getState().sessions.find((s) => s.id === 'a')?.categoryId).toBe('cat-empty');
  });

  it('db rejection re-throws and leaves state unchanged', async () => {
    const { setSessionCategory } = await import('../db/client');
    (setSessionCategory as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'));

    await expect(
      act(async () => {
        await useSessionStore.getState().setSessionCategory('a', 'cat-1');
      })
    ).rejects.toThrow('boom');

    expect(useSessionStore.getState().sessions.find((s) => s.id === 'a')).toEqual(makeSession('a', 'A'));
  });

  it('purgeSessionsFromState([]) is a no-op (state unchanged — empty category with-sessions path)', () => {
    const before = useSessionStore.getState();
    const sessionsBefore = [...before.sessions];

    act(() => {
      useSessionStore.getState().purgeSessionsFromState([]);
    });

    const after = useSessionStore.getState();
    expect(after.sessions).toEqual(sessionsBefore);
    expect(after.activeSessionId).toBe(before.activeSessionId);
    expect(after.pendingSessionId).toBe(before.pendingSessionId);
  });

  it('purgeSessionsFromState removes the listed sessions and nulls a matching active id', () => {
    act(() => {
      useSessionStore.setState({
        sessions: [makeSession('a', 'A', 'cat-1'), makeSession('b', 'B')],
        activeSessionId: 'a',
      });
    });

    act(() => {
      useSessionStore.getState().purgeSessionsFromState(['a']);
    });

    const after = useSessionStore.getState();
    expect(after.sessions.map((s) => s.id)).toEqual(['b']);
    expect(after.activeSessionId).toBeNull();
  });
});

describe('applyAutoAssignedCategory', () => {
  const makeSession = (id: string, name: string, categoryId: string | null = null): Session => ({
    id,
    name,
    model: 'm1',
    systemPrompt: '',
    categoryId,
    createdAt: 1,
    updatedAt: 1,
  });

  it('patches an uncategorized session into the given category, at the FRONT of that category subsequence', () => {
    act(() => {
      useSessionStore.setState({
        sessions: [makeSession('c1', 'C1', 'cat-1'), makeSession('a', 'A'), makeSession('b', 'B')],
      });
    });

    act(() => {
      useSessionStore.getState().applyAutoAssignedCategory('a', 'cat-1');
    });

    const after = useSessionStore.getState();
    expect(after.sessions.map((s) => s.id)).toEqual(['a', 'c1', 'b']);
    expect(after.sessions.find((s) => s.id === 'a')?.categoryId).toBe('cat-1');
  });

  it('appends when the category has no existing member yet (position is moot — the session is the sole one)', () => {
    act(() => {
      useSessionStore.setState({
        sessions: [makeSession('a', 'A'), makeSession('b', 'B', 'cat-other')],
      });
    });

    act(() => {
      useSessionStore.getState().applyAutoAssignedCategory('a', 'cat-1');
    });

    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(['b', 'a']);
  });

  it('is a no-op when the session is unknown', () => {
    act(() => {
      useSessionStore.setState({ sessions: [makeSession('a', 'A')] });
    });
    const before = useSessionStore.getState().sessions;

    act(() => {
      useSessionStore.getState().applyAutoAssignedCategory('ghost', 'cat-1');
    });

    expect(useSessionStore.getState().sessions).toBe(before); // same reference — set() never ran a change
  });

  it('is a no-op when the session already has a category (stale/late result guard)', () => {
    act(() => {
      useSessionStore.setState({ sessions: [makeSession('a', 'A', 'cat-existing')] });
    });

    act(() => {
      useSessionStore.getState().applyAutoAssignedCategory('a', 'cat-1');
    });

    expect(useSessionStore.getState().sessions.find((s) => s.id === 'a')?.categoryId).toBe('cat-existing');
  });
});
