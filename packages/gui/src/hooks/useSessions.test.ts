import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useSessions } from './useSessions';
import type { Session, GeneratingSessionEntry, PendingResponseEntry } from '../types';

vi.mock('../stores/sessionStore', () => ({
  useSessionStore: vi.fn(),
}));

const { useSessionStore } = await import('../stores/sessionStore');

vi.mock('../stores/chatStore', () => ({
  useChatStore: vi.fn(),
}));

const { useChatStore } = await import('../stores/chatStore');

const makeSession = (id: string, name: string): Session => ({
  id,
  name,
  model: 'model1',
  systemPrompt: '',
  createdAt: 0,
  updatedAt: 0,
});

const entry = (): GeneratingSessionEntry => ({ abortController: new AbortController(), startedAt: 0 });

const pendingEntry = (): PendingResponseEntry => ({ chunks: ['data'], messageId: 'm1', createdAt: 0 });

const mockSessionStore = (over: {
  sessions?: Session[];
  activeSessionId?: string | null;
  pendingSessionId?: string | null;
  isLoading?: boolean;
}): void => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (useSessionStore as any).mockImplementation(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (selector: (s: any) => any) =>
      selector({
        sessions: [makeSession('s1', 'Test')],
        activeSessionId: 's1',
        pendingSessionId: null,
        isLoading: false,
        loadSessions: vi.fn(),
        createSession: vi.fn(),
        deleteSession: vi.fn(),
        renameSession: vi.fn(),
        switchSession: vi.fn(),
        ...over,
      }),
  );
};

const mockChatStore = (over: { generating?: string[]; pending?: string[] }): void => {
  const generating = new Map<string, GeneratingSessionEntry>();
  for (const id of over.generating ?? []) generating.set(id, entry());
  const pending = new Map<string, PendingResponseEntry>();
  for (const id of over.pending ?? []) pending.set(id, pendingEntry());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (useChatStore as any).mockImplementation(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (selector: (s: any) => any) => selector({ generatingSessions: generating, pendingResponses: pending }),
  );
};

describe('useSessions Hook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should return session data', () => {
    mockSessionStore({ sessions: [makeSession('s1', 'Test')], activeSessionId: 's1' });
    mockChatStore({});

    const { result } = renderHook(() => useSessions());
    expect(result.current.sessions).toEqual([makeSession('s1', 'Test')]);
    expect(result.current.activeSession).not.toBeNull();
    expect(result.current.activeSessionId).toBe('s1');
    expect(result.current.pendingSessionId).toBeNull();
  });

  it('should filter out pending "New Chat" sessions from displayed sessions', () => {
    mockSessionStore({
      sessions: [makeSession('pending-1', 'New Chat'), makeSession('regular-1', 'My Chat')],
      activeSessionId: null,
      pendingSessionId: 'pending-1',
    });
    mockChatStore({});

    const { result } = renderHook(() => useSessions());
    expect(result.current.sessions).toHaveLength(1);
    expect(result.current.sessions[0].id).toBe('regular-1');
    expect(result.current.pendingSessionId).toBe('pending-1');
  });

  it('should show renamed pending session', () => {
    mockSessionStore({
      sessions: [makeSession('pending-1', 'My Chat')],
      activeSessionId: null,
      pendingSessionId: 'pending-1',
    });
    mockChatStore({});

    const { result } = renderHook(() => useSessions());
    expect(result.current.sessions).toHaveLength(1);
    expect(result.current.sessions[0].name).toBe('My Chat');
  });

  it('filter does NOT hide active "New Chat" session when no pending', () => {
    mockSessionStore({
      sessions: [makeSession('active-1', 'New Chat'), makeSession('regular-1', 'My Chat')],
      activeSessionId: 'active-1',
      pendingSessionId: null,
    });
    mockChatStore({});

    const { result } = renderHook(() => useSessions());
    expect(result.current.sessions).toHaveLength(2);
    expect(result.current.sessions[0].id).toBe('active-1');
    expect(result.current.sessions[0].name).toBe('New Chat');
    expect(result.current.sessions[1].id).toBe('regular-1');
  });

  it('filter with multiple sessions: pending "New Chat" excluded, renamed + active included', () => {
    mockSessionStore({
      sessions: [
        makeSession('pending-1', 'New Chat'),
        makeSession('renamed-1', 'Renamed Chat'),
        makeSession('active-1', 'Active Chat'),
      ],
      activeSessionId: 'active-1',
      pendingSessionId: 'pending-1',
    });
    mockChatStore({});

    const { result } = renderHook(() => useSessions());
    expect(result.current.sessions).toHaveLength(2);
    expect(result.current.sessions[0].id).toBe('renamed-1');
    expect(result.current.sessions[1].id).toBe('active-1');
  });

  it('isSessionGenerating returns true for a generating session', () => {
    mockSessionStore({});
    mockChatStore({ generating: ['s1'] });

    const { result } = renderHook(() => useSessions());
    expect(result.current.isSessionGenerating('s1')).toBe(true);
    expect(result.current.isSessionGenerating('nonexistent')).toBe(false);
  });

  it('isSessionGenerating returns false when no session is generating', () => {
    mockSessionStore({});
    mockChatStore({});

    const { result } = renderHook(() => useSessions());
    expect(result.current.isSessionGenerating('s1')).toBe(false);
    expect(result.current.isSessionGenerating('any')).toBe(false);
  });

  it('isBackgroundGenerating is true only for a NON-active generating session', () => {
    // 'bg-1' is generating and is NOT the active session → true
    mockSessionStore({ activeSessionId: 's1', sessions: [makeSession('s1', 'Active'), makeSession('bg-1', 'Bg')] });
    mockChatStore({ generating: ['bg-1'] });

    const { result } = renderHook(() => useSessions());
    expect(result.current.isBackgroundGenerating('bg-1')).toBe(true);
    expect(result.current.isBackgroundGenerating('s1')).toBe(false);
  });

  it('isBackgroundGenerating is false for the ACTIVE generating session', () => {
    // 's1' is both active and generating → not a background badge
    mockSessionStore({ activeSessionId: 's1' });
    mockChatStore({ generating: ['s1'] });

    const { result } = renderHook(() => useSessions());
    expect(result.current.isBackgroundGenerating('s1')).toBe(false);
    expect(result.current.isSessionGenerating('s1')).toBe(true);
  });

  it('hasPendingResponse reflects the pendingResponses map', () => {
    mockSessionStore({});
    mockChatStore({ pending: ['s1'] });

    const { result } = renderHook(() => useSessions());
    expect(result.current.hasPendingResponse('s1')).toBe(true);
    expect(result.current.hasPendingResponse('nonexistent')).toBe(false);
  });

  it('hasPendingResponse is false when the map is empty', () => {
    mockSessionStore({});
    mockChatStore({});

    const { result } = renderHook(() => useSessions());
    expect(result.current.hasPendingResponse('s1')).toBe(false);
  });
});
