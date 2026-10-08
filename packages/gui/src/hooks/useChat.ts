import { useChatStore } from '../stores/chatStore';
import { useSessionStore } from '../stores/sessionStore';
import { isTurnActive, type TurnState } from '../utils/turnReducer';

/**
 * The active session's open turn — the ONE volatile value in the chat surface.
 * Its `blocks` array changes on every stream event (a new array per text
 * delta), so only components that actually render the in-flight answer should
 * subscribe to it. Everything else reads the stable booleans from `useChat`.
 */
export const useActiveTurn = (): TurnState | undefined => {
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  return useChatStore((s) => (activeSessionId ? s.turns.get(activeSessionId) : undefined));
};

/**
 * The stable, derived chat surface for interactive controls: the active
 * session's status booleans plus the actions.
 *
 * Every selector returns a primitive (a boolean) or a stable action
 * reference, never the turn itself — so a component that reads only this
 * does NOT re-render on text deltas. It re-renders just when a turn opens or
 * settles, switches status, or the active session changes. The volatile turn
 * lives in `useActiveTurn`.
 */
export const useChat = () => {
  const sendMessage = useChatStore((s) => s.sendMessage);
  const stopGeneration = useChatStore((s) => s.stopGeneration);
  const abortSession = useChatStore((s) => s.abortSession);

  const activeSessionId = useSessionStore((s) => s.activeSessionId);

  const isStreaming = useChatStore((s) => {
    const turn = activeSessionId ? s.turns.get(activeSessionId) : undefined;
    return isTurnActive(turn);
  });
  const isThinking = useChatStore((s) => {
    const turn = activeSessionId ? s.turns.get(activeSessionId) : undefined;
    return turn?.status === 'thinking';
  });
  const isPreparing = useChatStore((s) => {
    const turn = activeSessionId ? s.turns.get(activeSessionId) : undefined;
    return turn?.status === 'preparing';
  });
  // Any non-active session holding an open turn drives the background badge.
  // The map only ever holds unsettled turns (settled ones are dropped by
  // finalizeTurn), so membership alone is the signal — same as before, just a
  // stable boolean instead of the whole Map.
  const hasBackgroundGenerating = useChatStore((s) => {
    for (const id of s.turns.keys()) {
      if (id !== activeSessionId) return true;
    }
    return false;
  });

  return {
    isStreaming,
    isThinking,
    isPreparing,
    hasBackgroundGenerating,
    sendMessage,
    stopGeneration,
    abortSession,
  };
};