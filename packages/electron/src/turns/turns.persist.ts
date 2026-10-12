import { STOPPED_MARKER, FAILED_MARKER } from '@lrd-chat/shared/constants';
import { answerText, toolBlocks, type TurnState } from '@lrd-chat/shared/turn';
import { addMessage } from '../messages/messages.js';
import { getSession } from '../sessions/sessions.js';
import { getSettings } from '../settings/settings.js';
import { notifier } from '../notify/notify.js';
import { createLogger } from '../logging/logging.js';

const log = createLogger('turns');

/**
 * Persists a settled turn's outcome — the single settlement write path for
 * success, failure and stop alike (it used to live in the renderer's
 * `finalizeTurn`).
 *
 * Persistence policy (one row per outcome, never two for the same text).
 * "Some text" also covers "no text but at least one tool chip" — a turn that
 * only got as far as calling a tool before settling still gets an assistant
 * row, carrying just the chip(s):
 *
 * | outcome                    | assistant row      | system row           |
 * |-----------------------------|--------------------|----------------------|
 * | done                        | full answer         | —                    |
 * | aborted, some text/tools    | partial (+ chips)   | ⏹ Generation stopped |
 * | aborted, no text or tools   | —                   | ⏹ Generation stopped |
 * | error, some text/tools      | partial (+ chips)   | ⚠ Generation failed  |
 * | error, no text or tools     | —                   | ⚠ Generation failed  |
 *
 * The short marker is deliberate on both failure rows: the actionable message
 * (with its error code) goes to the renderer's toast, while history keeps a
 * one-line trace. It cannot be omitted — `recoverInterruptedGenerations`
 * treats a session whose last row is a `user` message as an interrupted
 * generation and would append a misleading "stopped" marker on next launch.
 *
 * Never throws: a failed write is logged and the turn still settles.
 */
export const persistSettledTurn = (turn: TurnState): void => {
  const { sessionId, status } = turn;
  // Checked per write, never cached: the delete flow aborts the turn and then
  // removes the session, so a row written after that would hit a session that
  // is already gone.
  const sessionExists = (): boolean => getSession(sessionId) !== null;
  if (!sessionExists()) return;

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

  try {
    if (text || tools.length > 0) {
      // On a completed turn the backend told us what it actually served, and
      // a legacy backend that told us nothing must stay unlabelled rather
      // than be labelled with a guess. An interrupted turn never got that
      // far, so it falls back to what was configured.
      const model = status === 'done' ? turn.model : turn.model || getSettings().selectedModel || undefined;
      addMessage({
        id: crypto.randomUUID(),
        sessionId,
        role: 'assistant',
        content: text,
        model,
        ...(tools.length > 0 ? { toolCalls: tools } : {}),
      });
      notifier.notifyChanged('messages', sessionId);
    }

    const marker = status === 'aborted' ? STOPPED_MARKER : status === 'error' ? FAILED_MARKER : null;
    if (marker && sessionExists()) {
      addMessage({ id: crypto.randomUUID(), sessionId, role: 'system', content: marker });
      notifier.notifyChanged('messages', sessionId);
    }
  } catch (error) {
    log.error(`Failed to persist turn outcome for session ${sessionId}:`, error);
  }
};
