import { eventsChannel } from '../../utils/eventsChannel';
import { useSessionStore } from '../sessionStore';
import { useUiStore } from '../uiStore';
import { formatGenerationError } from '../../utils/generationErrors';
import type { TurnState } from '@lrd-chat/shared/turn';
import type { PendingResponseEntry } from '../../types';

/**
 * What `settleTurn` needs from the chat store. Passed in rather than imported
 * so this module stays free of a store cycle and can be tested with a plain
 * object.
 */
export interface TurnSettleContext {
  /** Drop the settled turn from the per-session map. */
  clearTurn: (sessionId: string) => void;
  /** Primes the session's `messages` query cache with the rows just written. */
  primeMessages: (sessionId: string) => Promise<void>;
  setPendingResponse: (sessionId: string, entry: PendingResponseEntry) => void;
}

/**
 * The renderer's reaction to the main process's `settled` event — UI only.
 * By the time it runs the main process has already persisted the assistant
 * row and the stop/fail marker (and, on success, kicked off titling and
 * classification), so there is nothing to write here: no `addMessage`, no
 * title, no classification.
 *
 * What stays in the renderer is what depends on what the user is looking at:
 * the failure toast, dropping the live bubble in the right order, the
 * background-completion dot, and promoting a deferred "New Chat" session.
 */
export const settleTurn = async (turn: TurnState, ctx: TurnSettleContext): Promise<void> => {
  const { sessionId, status } = turn;

  const sessionStore = useSessionStore.getState();
  const isActive = sessionStore.activeSessionId === sessionId;
  // Fresh IPC read, not a cache lookup: the session list is backend-owned and
  // this is non-React code. The delete flow aborts the turn and then removes
  // the session, so it may already be gone.
  const sessionExists = async (): Promise<boolean> =>
    (await eventsChannel().getSession(sessionId).catch(() => null)) !== null;

  if (status === 'error') {
    const message = formatGenerationError(turn.error?.kind ?? 'other', turn.error?.status);
    const session = await eventsChannel().getSession(sessionId).catch(() => null);
    useUiStore.getState().showToast({
      severity: 'error',
      message: isActive ? message : `${session?.name ?? 'Chat'}: ${message}`,
      // A failure in a background session is only actionable once you are
      // looking at that session.
      ...(isActive ? {} : { action: { label: 'Open chat', onClick: () => sessionStore.switchSession(sessionId) } }),
    });
  }

  if (isActive) {
    // Prime the persisted messages BEFORE dropping the live turn, so the
    // in-flight `AssistantTurn` bubble is never removed from the DOM before
    // its persisted replacement is in `messages` to take its place — doing
    // it the other way around shrinks the scrollable content for one render,
    // which can make the browser clamp a scrolled-up viewport back toward
    // the bottom and get misread as the user re-latching to it.
    await ctx.primeMessages(sessionId);
    ctx.clearTurn(sessionId);
  } else {
    ctx.clearTurn(sessionId);
    if (status === 'done' && (await sessionExists())) {
      // Background success: the answer is already in the DB — the sidebar's
      // green dot (pendingResponses) is the way back to it.
      ctx.setPendingResponse(sessionId, { messageId: crypto.randomUUID(), createdAt: Date.now() });
    }
  }

  if (status === 'done') promotePending(sessionId);
};

/**
 * Promotes a deferred ("New Chat") session once its first turn succeeded, so
 * it shows up in the sidebar. Navigation state, hence renderer-side; the
 * title and category are the main process's job.
 */
const promotePending = (sessionId: string): void => {
  const ss = useSessionStore.getState();
  if (ss.pendingSessionId !== sessionId) return;
  // Only steal focus if the user is still looking at this session — a
  // background pending session (the user navigated elsewhere while its first
  // response streamed) must not yank activeSessionId back to it. It still
  // needs to stop being "pending" so it shows up in the sidebar.
  if (ss.activeSessionId === sessionId) ss.promotePendingToActive();
  else ss.setPendingSessionId(null);
};
