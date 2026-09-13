import React from 'react';
import { useSessionStore } from '../stores/sessionStore';
import { useChatStore } from '../stores/chatStore';

export const useSessions = () => {
  const sessions = useSessionStore((s) => s.sessions);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const pendingSessionId = useSessionStore((s) => s.pendingSessionId);
  const isLoading = useSessionStore((s) => s.isLoading);
  const loadSessions = useSessionStore((s) => s.loadSessions);
  const createSession = useSessionStore((s) => s.createSession);
  const deleteSession = useSessionStore((s) => s.deleteSession);
  const renameSession = useSessionStore((s) => s.renameSession);
  const switchSession = useSessionStore((s) => s.switchSession);

  // Per-session generation state from chatStore — single source of truth.
  const generatingSessions = useChatStore((s) => s.generatingSessions);
  const pendingResponses = useChatStore((s) => s.pendingResponses);

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;

  const displayedSessions = pendingSessionId
    ? sessions.filter((s) => !(s.id === pendingSessionId && s.name === 'New Chat'))
    : sessions;

  // Memoized helper: the session has an in-flight generation (any session).
  const isSessionGenerating = React.useMemo(
    () => (sessionId: string) => generatingSessions.has(sessionId),
    [generatingSessions]
  );

  // Background (non-active) session is generating — drives the blue sidebar badge.
  const isBackgroundGenerating = React.useMemo(
    () => (sessionId: string) => generatingSessions.has(sessionId) && sessionId !== activeSessionId,
    [generatingSessions, activeSessionId]
  );

  const hasPendingResponse = React.useMemo(
    () => (sessionId: string) => pendingResponses.has(sessionId),
    [pendingResponses]
  );

  return {
    sessions: displayedSessions,
    activeSession,
    activeSessionId,
    pendingSessionId,
    hasPendingResponse,
    isSessionGenerating,
    isBackgroundGenerating,
    isLoading,
    loadSessions,
    createSession,
    deleteSession,
    renameSession,
    switchSession,
  };
};
