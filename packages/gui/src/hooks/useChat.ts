import { useChatStore } from '../stores/chatStore';
import { useSessionStore } from '../stores/sessionStore';
import { isTurnActive } from '../utils/turnReducer';

/**
 * The chat surface for components. Everything about the in-flight answer is
 * derived from ONE record — the active session's turn — rather than read from
 * half a dozen parallel store fields.
 *
 * The persisted message list is NOT here: read it with `useMessages(sessionId)`
 * (TanStack Query, broadcast-refreshed).
 */
export const useChat = () => {
  const sendMessage = useChatStore((s) => s.sendMessage);
  const stopGeneration = useChatStore((s) => s.stopGeneration);
  const abortSession = useChatStore((s) => s.abortSession);

  const turns = useChatStore((s) => s.turns);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const turn = activeSessionId ? turns.get(activeSessionId) : undefined;

  return {
    /** The active session's open turn, or undefined when nothing is running. */
    turn,
    isStreaming: isTurnActive(turn),
    isThinking: turn?.status === 'thinking',
    /** Another session is generating while you look at this one. */
    hasBackgroundGenerating: Array.from(turns.keys()).some((id) => id !== activeSessionId),
    sendMessage,
    stopGeneration,
    abortSession,
  };
};