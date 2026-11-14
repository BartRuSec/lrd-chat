import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSessionStore } from '../stores/sessionStore';
import { useChatStore } from '../stores/chatStore';
import { eventsChannel } from '../utils/eventsChannel';
import { nextForkName } from '../utils/naming';
import type { Session } from '../types';

export const SESSIONS_QUERY_KEY = ['sessions'] as const;

/**
 * Fork/split a message range into a brand-new session and switch to it.
 * Exposed as a plain (non-hook) helper so both the interactive `useSessions`
 * facade and the memoized `MessageBubble` (which must NOT subscribe to the
 * sessions query, or every bubble would re-render on each refetch) share the
 * exact name-generation + IPC + switch logic. The session list is read
 * fresh over IPC at fork time (one extra read for a rare user action) so a
 * memo leaf like `MessageBubble` needs no query subscription or client.
 */
export const forkToNewChat = async (
  sourceSessionId: string,
  anchorMessageId: string,
  mode: 'prefix' | 'suffix',
): Promise<Session> => {
  const sessions = await eventsChannel().getAllSessions();
  const source = sessions.find((s) => s.id === sourceSessionId);
  const newName = nextForkName(sessions, source?.name ?? 'Chat', mode === 'prefix' ? 'fork' : 'split');
  const session = await eventsChannel().forkSession(sourceSessionId, anchorMessageId, mode, newName);
  // Unlike createSession, fork/split auto-switches immediately — there's no
  // pending-session dance here (the App's activeSessionId effect loads the
  // new session's messages).
  useSessionStore.getState().switchSession(session.id);
  return session;
};

/**
 * Data-only session list — the backend read behind every consumer. The main
 * process's SQLite is the single source of truth, read via `session:getAll`;
 * freshness is announced by the `data:changed` broadcast (the root bridge in
 * main.tsx invalidates `['sessions']`), so there is no polling and no
 * renderer-side mirror. Split out of `useSessions` so a component that only
 * needs the list (e.g. App's reconciliation effects) can subscribe to the
 * query WITHOUT also subscribing to chatStore's per-session generation state
 * (which would re-render it on every stream event).
 */
export const useSessionList = () => {
  const { data: sessions = [], isPending: isLoading } = useQuery({
    queryKey: SESSIONS_QUERY_KEY,
    queryFn: () => eventsChannel().getAllSessions(),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  return { sessions, isLoading };
};

/**
 * The full session facade for interactive components (Sidebar): the list,
 * the navigation cursor, per-session generation state, and the actions.
 * Actions are plain awaited IPC — they write through the backend and let the
 * broadcast (not an optimistic local patch) update the list. The only local
 * state touched is navigation (switch/active/pending + pendingResponses
 * cleanup), which has no backend counterpart.
 */
export const useSessions = () => {
  const { sessions, isLoading } = useSessionList();

  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const pendingSessionId = useSessionStore((s) => s.pendingSessionId);
  const switchSession = useSessionStore((s) => s.switchSession);

  // Per-session generation state from chatStore — single source of truth.
  const turns = useChatStore((s) => s.turns);
  const pendingResponses = useChatStore((s) => s.pendingResponses);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  const isSessionGenerating = useMemo(
    () => (sessionId: string) => turns.has(sessionId),
    [turns],
  );

  // Background (non-active) session is generating — drives the blue badge.
  const isBackgroundGenerating = useMemo(
    () => (sessionId: string) => turns.has(sessionId) && sessionId !== activeSessionId,
    [turns, activeSessionId],
  );

  const hasPendingResponse = useMemo(
    () => (sessionId: string) => pendingResponses.has(sessionId),
    [pendingResponses],
  );

  // --- Actions ---------------------------------------------------------

  const createSession = useCallback(
    async (name: string, model: string, systemPrompt?: string, number?: number): Promise<Session> => {
      // D-5: a "New Chat" name is numbered ("New Chat #N") whenever the caller
      // passes a number — both the "+" button and deferred (first-message)
      // creation do, via `nextNewChatNumber`, so the name is consistent
      // regardless of which path created the session.
      const finalName = typeof number === 'number' ? `${name} #${number}` : name;
      return eventsChannel().createSession(finalName, model, systemPrompt || '');
      // NOTE: activeSessionId is NOT set here — chatStore's deferred
      // first-message dance (or the "+" button's own switch) owns that.
    },
    [],
  );

  const forkSession = useCallback(
    (sourceSessionId: string, anchorMessageId: string, mode: 'prefix' | 'suffix'): Promise<Session> =>
      forkToNewChat(sourceSessionId, anchorMessageId, mode),
    [],
  );

  const deleteSession = useCallback(async (id: string): Promise<void> => {
    // Abort any in-flight generation BEFORE the DB delete so the post-abort
    // persist path in sendMessage sees the session already gone. No-op if the
    // session is not generating.
    useChatStore.getState().abortSession(id);
    await eventsChannel().deleteSession(id); // deletes messages (FK) + session row
    purgeNavigation([id]);
  }, []);

  // Batch delete: N x the existing `session:delete` channel (no new IPC).
  // Abort ALL in-flight generations BEFORE any DB delete (mirrors the single
  // path's abort-before-delete contract).
  const deleteSessions = useCallback(async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return;
    for (const id of ids) {
      useChatStore.getState().abortSession(id);
    }
    await Promise.all(ids.map((id) => eventsChannel().deleteSession(id)));
    purgeNavigation(ids);
  }, []);

  const renameSession = useCallback(async (id: string, name: string): Promise<void> => {
    await eventsChannel().renameSession(id, name);
    // Clear pending if the pending ("New Chat") session was renamed — it's no
    // longer an unnamed first-message session.
    const ss = useSessionStore.getState();
    if (ss.pendingSessionId === id) ss.setPendingSessionId(null);
  }, []);

  const regenerateTitle = useCallback(async (id: string): Promise<string> => {
    return eventsChannel().regenerateSessionTitle(id); // throws on failure — the caller toasts
  }, []);

  const reorderSessions = useCallback(async (orderedIds: string[]): Promise<void> => {
    await eventsChannel().reorderSessions(orderedIds); // throws on failure — the caller toasts
  }, []);

  const setSessionCategory = useCallback(
    async (sessionId: string, categoryId: string | null): Promise<void> => {
      // Embeddings config is main-process-owned — only the ids cross IPC.
      // Ordering (end-append `sort_order`) is the DB's job; the broadcast
      // refetches the list, so no local splice.
      await eventsChannel().setSessionCategory(sessionId, categoryId);
    },
    [],
  );

  const setSessionPinned = useCallback(async (sessionId: string, pinned: boolean): Promise<void> => {
    await eventsChannel().setSessionPinned(sessionId, pinned); // the broadcast refetches the list
  }, []);

  return {
    sessions,
    isLoading,
    activeSession,
    activeSessionId,
    pendingSessionId,
    hasPendingResponse,
    isSessionGenerating,
    isBackgroundGenerating,
    createSession,
    forkSession,
    deleteSession,
    deleteSessions,
    renameSession,
    regenerateTitle,
    reorderSessions,
    setSessionCategory,
    setSessionPinned,
    switchSession,
  };
};

/**
 * Navigation-only cleanup after a session delete: drop the id from
 * active/pending and from chatStore's pendingResponses. The LIST removal
 * itself rides the `data:changed` broadcast — nothing here mirrors the DB.
 */
export function purgeNavigation(ids: string[]): void {
  if (ids.length === 0) return;
  const idSet = new Set(ids);
  const ss = useSessionStore.getState();
  if (ss.activeSessionId !== null && idSet.has(ss.activeSessionId)) ss.switchSession(null);
  if (ss.pendingSessionId !== null && idSet.has(ss.pendingSessionId)) ss.setPendingSessionId(null);

  const chatState = useChatStore.getState();
  if (ids.some((id) => chatState.pendingResponses.has(id))) {
    const newPending = new Map(chatState.pendingResponses);
    for (const id of ids) newPending.delete(id);
    useChatStore.setState({ pendingResponses: newPending });
  }
}
