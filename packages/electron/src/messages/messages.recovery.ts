import { addMessage, findInterruptedSessionIds } from './messages.data.js';
import { notifier } from '../notify/notify.js';
import { createLogger } from '../logging/logging.js';

const log = createLogger('messages');

/**
 * The system marker recovery appends to a session that was left mid-
 * generation (its last persisted message is a `user` message) — the same
 * text `finalizeTurn.ts`'s `STOPPED_MARKER` writes for an in-app stop, so the
 * two paths are indistinguishable to the renderer.
 */
export const STOPPED_MARKER = '⏹ Generation stopped';

/**
 * Startup recovery: marks every session whose last persisted message is a
 * `user` message (the process died, or the stream was interrupted, mid-
 * generation) with a system marker, so a session never appears to be
 * silently waiting.
 *
 * Runs once in the main process before the first window is created
 * (`main.ts`), so the renderer's first `messages:get` already sees the
 * marker. Idempotent by construction — the second run's `findInterruptedSessionIds`
 * matches nothing, because the last row is now `system`. Per-session
 * isolation: one failing session must not block the others.
 *
 * The `notifier.notifyChanged('messages', sessionId)` broadcasts are no-ops at this
 * point (no windows exist yet) but keep the function honest if it is ever
 * called again after windows open.
 */
export const recoverInterruptedGenerations = (): void => {
  for (const sessionId of findInterruptedSessionIds()) {
    try {
      addMessage({
        id: crypto.randomUUID(),
        sessionId,
        role: 'system',
        content: STOPPED_MARKER,
      });
      notifier.notifyChanged('messages', sessionId);
    } catch (error) {
      log.error(`Recovery failed for session ${sessionId}:`, error);
    }
  }
};
