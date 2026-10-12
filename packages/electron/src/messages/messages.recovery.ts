import { STOPPED_MARKER } from '@lrd-chat/shared/constants';
import { addMessage, findInterruptedSessionIds } from './messages.data.js';
import { notifier } from '../notify/notify.js';
import { createLogger } from '../logging/logging.js';

const log = createLogger('messages');

// Re-exported for the messages entry point; the text is shared with the turn
// settlement path (`turns/`), which writes the same marker for an in-app stop,
// so the two are indistinguishable to the renderer.
export { STOPPED_MARKER };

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
