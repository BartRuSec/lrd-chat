import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useSessions } from './useSessions';
import { useDataChangedInvalidation } from './useDataChangedInvalidation';
import { useSessionStore } from '../stores/sessionStore';
import { setEventsChannel, emitDataChanged } from '../test/eventsChannel';
import type { Session, PendingResponseEntry } from '../types';
import { createTurn } from '@lrd-chat/shared/turn';

const makeSession = (id: string, name: string, categoryId: string | null = null): Session => ({
  id, name, model: 'model1', systemPrompt: '', categoryId, pinned: false, createdAt: 0, updatedAt: 0,
});
const pendingEntry = (): PendingResponseEntry => ({ messageId: 'm1', createdAt: 0 });

// --- chatStore mock: only the generation state useSessions reads --------
const chat = vi.hoisted(() => ({
  turns: new Map<string, unknown>(),
  pendingResponses: new Map<string, PendingResponseEntry>(),
  abortSession: vi.fn(),
}));
vi.mock('../stores/chatStore', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const useChatStore = (selector: (s: any) => unknown) => selector(chat);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (useChatStore as any).getState = () => chat;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (useChatStore as any).setState = (p: object) => Object.assign(chat, p);
  return { useChatStore };
});

// --- backend double ------------------------------------------------------
const db = vi.hoisted(() => ({
  getAllSessions: vi.fn(async (): Promise<Session[]> => []),
  createSession: vi.fn(async (name: string, _model: string, _systemPrompt?: string): Promise<Session> =>
    makeSession(crypto.randomUUID(), name)),
  forkSession: vi.fn(async (_src: string, _anchor: string, _mode: 'prefix' | 'suffix', name: string): Promise<Session> =>
    makeSession('forked-1', name)),
  deleteSession: vi.fn(async (): Promise<void> => undefined),
  renameSession: vi.fn(async (): Promise<void> => undefined),
  reorderSessions: vi.fn(async (): Promise<void> => undefined),
  setSessionCategory: vi.fn(async (id: string, categoryId: string | null): Promise<Session> =>
    makeSession(id, 's', categoryId)),
  getSession: vi.fn(async (): Promise<Session | null> => null),
}));

// A fresh QueryClient + the root data:changed bridge per test — mirrors the
// production wiring in main.tsx so refetch-on-broadcast is exercised for real.
const renderSessions = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false } },
  });
  const Bridge: React.FC = () => {
    useDataChangedInvalidation();
    return null;
  };
  const Wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <QueryClientProvider client={queryClient}>
      <Bridge />
      {children}
    </QueryClientProvider>
  );
  return renderHook(() => useSessions(), { wrapper: Wrapper });
};

beforeEach(() => {
  setEventsChannel(db);
  useSessionStore.setState({ activeSessionId: null, pendingSessionId: null });
  chat.turns = new Map();
  chat.pendingResponses = new Map();
  chat.abortSession.mockClear();
});

describe('useSessions — backend list via TanStack Query', () => {
  it('fetches the session list on mount', async () => {
    db.getAllSessions.mockResolvedValueOnce([makeSession('s1', 'A')]);
    const { result } = renderSessions();
    await waitFor(() => expect(result.current.sessions).toEqual([makeSession('s1', 'A')]));
    expect(result.current.isLoading).toBe(false);
  });

  it('refetches when the main broadcasts the sessions domain', async () => {
    db.getAllSessions.mockResolvedValueOnce([makeSession('s1', 'A')]);
    const { result } = renderSessions();
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(['s1']));

    db.getAllSessions.mockResolvedValueOnce([makeSession('s1', 'A'), makeSession('s2', 'B')]);
    act(() => emitDataChanged({ domain: 'sessions' }));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(['s1', 's2']));
  });

  it('ignores broadcasts for other domains (no sessions refetch)', async () => {
    db.getAllSessions.mockResolvedValueOnce([makeSession('s1', 'A')]);
    const { result } = renderSessions();
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(['s1']));

    db.getAllSessions.mockClear();
    act(() => emitDataChanged({ domain: 'categories' }));
    // Give any (incorrect) refetch a chance to run.
    await new Promise((r) => setTimeout(r, 0));
    expect(db.getAllSessions).not.toHaveBeenCalled();
    expect(result.current.sessions.map((s) => s.id)).toEqual(['s1']);
  });
});

describe('useSessions — navigation + generation state', () => {
  it('exposes the active/pending cursor and resolves the active session', async () => {
    db.getAllSessions.mockResolvedValueOnce([makeSession('s1', 'A'), makeSession('p1', 'New Chat')]);
    useSessionStore.setState({ activeSessionId: 's1', pendingSessionId: 'p1' });
    const { result } = renderSessions();
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));
    expect(result.current.activeSessionId).toBe('s1');
    expect(result.current.pendingSessionId).toBe('p1');
    expect(result.current.activeSession?.id).toBe('s1');
  });

  it('isSessionGenerating / isBackgroundGenerating read the chat store turns', async () => {
    db.getAllSessions.mockResolvedValueOnce([makeSession('s1', 'A'), makeSession('bg', 'B')]);
    useSessionStore.setState({ activeSessionId: 's1' });
    chat.turns = new Map([
      ['s1', createTurn('s1', 't1', 'streaming', 0)],
      ['bg', createTurn('bg', 't2', 'streaming', 0)],
    ]);
    const { result } = renderSessions();
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));
    expect(result.current.isSessionGenerating('bg')).toBe(true);
    expect(result.current.isBackgroundGenerating('bg')).toBe(true);
    // The active generating session is not a "background" badge.
    expect(result.current.isSessionGenerating('s1')).toBe(true);
    expect(result.current.isBackgroundGenerating('s1')).toBe(false);
  });

  it('hasPendingResponse reads the chat store pendingResponses', async () => {
    db.getAllSessions.mockResolvedValueOnce([makeSession('s1', 'A')]);
    chat.pendingResponses = new Map([['s1', pendingEntry()]]);
    const { result } = renderSessions();
    await waitFor(() => expect(result.current.sessions).toHaveLength(1));
    expect(result.current.hasPendingResponse('s1')).toBe(true);
    expect(result.current.hasPendingResponse('nope')).toBe(false);
  });
});

describe('useSessions — actions are plain awaited IPC', () => {
  it('createSession numbers the name and does not touch the active cursor', async () => {
    const { result } = renderSessions();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(async () => {
      await result.current.createSession('New Chat', 'model1', '', 3);
    });
    expect(db.createSession).toHaveBeenCalledWith('New Chat #3', 'model1', '');
    expect(useSessionStore.getState().activeSessionId).toBeNull();
  });

  it('deleteSession aborts, calls IPC, and purges the navigation state', async () => {
    db.getAllSessions.mockResolvedValueOnce([makeSession('s1', 'A')]);
    useSessionStore.setState({ activeSessionId: 's1', pendingSessionId: 's1' });
    const { result } = renderSessions();
    await waitFor(() => expect(result.current.sessions).toHaveLength(1));
    await act(async () => {
      await result.current.deleteSession('s1');
    });
    expect(chat.abortSession).toHaveBeenCalledWith('s1');
    expect(db.deleteSession).toHaveBeenCalledWith('s1');
    expect(useSessionStore.getState().activeSessionId).toBeNull();
    expect(useSessionStore.getState().pendingSessionId).toBeNull();
  });

  it('renameSession clears pending when the pending session is renamed', async () => {
    useSessionStore.setState({ pendingSessionId: 'p1' });
    const { result } = renderSessions();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(async () => {
      await result.current.renameSession('p1', 'My Chat');
    });
    expect(db.renameSession).toHaveBeenCalledWith('p1', 'My Chat');
    expect(useSessionStore.getState().pendingSessionId).toBeNull();
  });

  it('reorderSessions and setSessionCategory forward to IPC unchanged', async () => {
    const { result } = renderSessions();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(async () => {
      await result.current.reorderSessions(['a', 'b']);
      await result.current.setSessionCategory('s1', 'cat1');
    });
    expect(db.reorderSessions).toHaveBeenCalledWith(['a', 'b']);
    expect(db.setSessionCategory).toHaveBeenCalledWith('s1', 'cat1');
  });

  it('forkSession names the copy from the list and switches to it', async () => {
    const source = makeSession('src', 'Original');
    // Persistent: the mount query AND the fork's own fresh read both resolve to it.
    db.getAllSessions.mockResolvedValue([source]);
    const { result } = renderSessions();
    await waitFor(() => expect(result.current.sessions).toHaveLength(1));
    await act(async () => {
      await result.current.forkSession('src', 'm1', 'prefix');
    });
    expect(db.forkSession).toHaveBeenCalledWith('src', 'm1', 'prefix', expect.stringContaining('Original'));
    expect(useSessionStore.getState().activeSessionId).toBe('forked-1');
  });
});
