import { eventsChannel } from '../../utils/eventsChannel';
import { useSessionStore } from '../sessionStore';
import { fetchSettings } from '../../hooks/useSettings';
import { useUiStore } from '../uiStore';
import { isNewChatName } from '../../utils/naming';
import { formatGenerationError } from '../../utils/generationErrors';
import { answerText, toolBlocks, type TurnState } from '../../utils/turnReducer';
import type { PendingResponseEntry } from '../../types';
import { generateSessionTitle, generateTitleWithAI } from './title';

/** History marker for a generation the user stopped. */
export const STOPPED_MARKER = '⏹ Generation stopped';
/** History marker for a generation that failed. */
export const FAILED_MARKER = '⚠ Generation failed';

/**
 * What `finalizeTurn` needs from the chat store. Passed in rather than
 * imported so this module stays free of a store cycle and can be tested with
 * a plain object.
 */
export interface TurnFinalizeContext {
  /** Drop the settled turn from the per-session map. */
  clearTurn: (sessionId: string) => void;
  /** Primes the session's `messages` query cache with the rows just written. */
  primeMessages: (sessionId: string) => Promise<void>;
  setPendingResponse: (sessionId: string, entry: PendingResponseEntry) => void;
  /** Expands the category if auto-assign moved the session into a collapsed one. */
  expandCategoryIfCollapsed: (categoryId: string) => void;
}

/**
 * The single settlement path for a turn — success, failure and stop alike.
 *
 * Persistence policy (one row per outcome, never two for the same text).
 * "Some text" here also covers "no text but at least one tool chip" — a turn
 * that only got as far as calling a tool before settling still gets an
 * assistant row, carrying just the chip(s):
 *
 * | outcome                    | assistant row      | system row           | toast |
 * |-----------------------------|--------------------|----------------------|-------|
 * | done                        | full answer         | —                    | —     |
 * | aborted, some text/tools    | partial (+ chips)   | ⏹ Generation stopped | —     |
 * | aborted, no text or tools   | —                   | ⏹ Generation stopped | —     |
 * | error, some text/tools      | partial (+ chips)   | ⚠ Generation failed  | yes   |
 * | error, no text or tools     | —                   | ⚠ Generation failed  | yes   |
 *
 * The short marker is deliberate on both failure rows: the actionable message
 * (with its error code) goes to the toast, while history keeps a one-line
 * trace. It cannot be omitted entirely — `recoverInterruptedGenerations`
 * treats a session whose last row is a `user` message as an interrupted
 * generation and would append a misleading "stopped" marker on next launch.
 */
export const finalizeTurn = async (turn: TurnState, ctx: TurnFinalizeContext): Promise<void> => {
  const { sessionId, status } = turn;

  const sessionStore = useSessionStore.getState();
  const isActive = sessionStore.activeSessionId === sessionId;
  // Re-read per write, never captured: the delete flow aborts the turn and
  // then removes the session, so a row written from a stale snapshot would
  // hit a session that is already gone. The session list is backend-owned,
  // so this is a fresh IPC read (non-React code), not a cache lookup.
  const sessionExists = async (): Promise<boolean> =>
    (await eventsChannel().getSession(sessionId).catch(() => null)) !== null;
  const text = answerText(turn);
  // The turn is settled by construction here — a block still 'calling' never
  // got its matching tool-result (Stop mid-call, or the connection dropped)
  // and never will. Persisted as 'calling' it would render as a permanently
  // in-progress chip in history; 'error' reflects that it did not complete.
  const tools = toolBlocks(turn).map(({ callId, toolName, serverName, status: toolStatus, result, error }) => ({
    callId,
    toolName,
    serverName,
    status: toolStatus === 'calling' ? ('error' as const) : toolStatus,
    result,
    error: toolStatus === 'calling' ? (error ?? 'Interrupted before completion') : error,
  }));

  if (await sessionExists()) {
    if (text || tools.length > 0) {
      // On a completed turn the backend told us what it actually served, and
      // a legacy backend that told us nothing must stay unlabelled rather
      // than be labelled with a guess. An interrupted turn never got that
      // far, so it falls back to what was configured.
      const model =
        status === 'done'
          ? turn.model
          : turn.model || (await fetchSettings())?.selectedModel || undefined;
      await eventsChannel()
        .addMessage({
          id: crypto.randomUUID(),
          sessionId,
          role: 'assistant',
          content: text,
          model,
          ...(tools.length > 0 ? { toolCalls: tools } : {}),
        })
        .catch((e) => console.error('Failed to persist response:', e));
    }

    const marker = status === 'aborted' ? STOPPED_MARKER : status === 'error' ? FAILED_MARKER : null;
    if (marker && (await sessionExists())) {
      await eventsChannel()
        .addMessage({ id: crypto.randomUUID(), sessionId, role: 'system', content: marker })
        .catch((e) => console.error('Failed to persist turn marker:', e));
    }
  }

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

  if (status === 'done') await promoteAndTitle(sessionId, ctx);
};

/**
 * Promote a deferred ("New Chat") session, give it an AI-generated title, and
 * trigger embedding-based category auto-classification — only after a turn
 * actually succeeded, so a failed first message never renames or classifies
 * anything.
 *
 * Both titling and classification are gated on `isNewChatName(session.name)`
 * — the session's title staying "New Chat"-like is, in practice, "this is
 * still the first exchange" (the heuristic title fallback below almost
 * always renames it away from that on the very first successful turn), so
 * this one guard doubles as classification's "only once per session" gate
 * too — no separate "already attempted" column needed. Classification does
 * NOT wait on titling's own success; they just happen to share this trigger.
 */
const promoteAndTitle = async (sessionId: string, ctx: TurnFinalizeContext): Promise<void> => {
  const ss = useSessionStore.getState();
  if (ss.pendingSessionId === sessionId) {
    // Only steal focus if the user is still looking at this session — a
    // background pending session (the user navigated elsewhere while its
    // first response streamed) must not yank activeSessionId back to it.
    // It still needs to stop being "pending" so it shows up in the sidebar.
    if (ss.activeSessionId === sessionId) ss.promotePendingToActive();
    else ss.setPendingSessionId(null);
  }

  // Backend read (non-React code): the list is backend-owned.
  const session = await eventsChannel().getSession(sessionId).catch(() => null);
  if (!session || !isNewChatName(session.name)) return;

  const messages = await eventsChannel().getMessages(sessionId).catch(() => []);
  // Title first comes from AI generation (what the session is about). When AI
  // is unavailable or unhelpful, fall back to a language-agnostic heuristic on
  // the user's own message — so a session with no assistant reply still gets a
  // sensible name.
  const aiMsg = [...messages].reverse().find((m) => m.role === 'assistant')?.content ?? '';
  const userMsg = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  if (!userMsg) return;

  // Embeddings/connection settings are main-process-owned — the call
  // carries only the turn content.
  eventsChannel().classifySession({
    sessionId,
    userMsg,
    aiMsg,
  })
    .then((result) => {
      if (result.outcome === 'classified' && result.categoryId) {
        // The main process broadcasts `sessions` + `categories` after the
        // auto-assign commits, so the list refetches and the row regroups —
        // no local patch. We only expand the (possibly collapsed) category.
        ctx.expandCategoryIfCollapsed(result.categoryId);
      }
    })
    .catch((e) => console.error('Auto-classification failed:', e));

  try {
    const title = await generateTitleWithAI(userMsg, aiMsg);
    if (title && title !== 'New Chat') {
      await eventsChannel().renameSession(sessionId, title);
      return;
    }
    const fallback = await generateSessionTitle(userMsg);
    if (fallback && fallback !== 'New Chat') await eventsChannel().renameSession(sessionId, fallback);
  } catch (e) {
    console.error('Failed to generate AI title, falling back to heuristic:', e);
  }
};
