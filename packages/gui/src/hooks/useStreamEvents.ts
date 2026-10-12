import { useEffect } from 'react';
import { useChatStore } from '../stores/chatStore';
import { eventsChannel } from '../utils/eventsChannel';
import type { StreamEnvelope } from '@lrd-chat/shared/stream';

// rAF with a setTimeout fallback so the hook also works in environments
// without an animation frame (headless test runners). Renderer (Chromium)
// always has it, so the fast path is the one that matters.
const hasRaf = typeof requestAnimationFrame === 'function';
const raf = (cb: () => void): number =>
  hasRaf ? requestAnimationFrame(cb) : (setTimeout(cb, 16) as unknown as number);
const cancelRaf = (id: number): void => {
  if (hasRaf) cancelAnimationFrame(id);
  else clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
};

/**
 * Subscribes to `ai:stream-event` and pipes every envelope into the chat
 * store. Mounted once at the app root — the main process is the single
 * source of truth for "which sessions are streaming", so this is a
 * pass-through with no per-session bookkeeping.
 *
 * Text deltas are coalesced per animation frame: a burst of tokens is held
 * in a per-session buffer and applied as ONE store update on the next frame
 * (or immediately if a structural/terminal event for that session — or a
 * turn/round boundary — arrives first). Structural and terminal events are
 * always applied synchronously, in order, with that session's buffered text
 * flushed ahead of them. This bounds the render churn from "per token" to
 * "per frame" without changing event ordering or the final text (the terminal
 * `done` still carries the authoritative full content).
 */
export const useStreamEvents = (): void => {
  useEffect(() => {
    const apply = useChatStore.getState().applyStreamEvent;

    // One combined pending delta per session (the map holds only unsettled
    // turns, so there is at most one active turnId/round per session).
    const pending = new Map<string, { turnId: string; round: number; text: string }>();
    let frameId: number | null = null;

    const flushSession = (sessionId: string): void => {
      const entry = pending.get(sessionId);
      if (!entry) return;
      pending.delete(sessionId);
      apply({ sessionId, turnId: entry.turnId, round: entry.round, event: { type: 'text-delta', text: entry.text } });
    };

    const flushAll = (): void => {
      for (const sessionId of [...pending.keys()]) flushSession(sessionId);
      frameId = null;
    };

    const schedule = (): void => {
      if (frameId == null) frameId = raf(flushAll);
    };

    const off = eventsChannel().onStreamEvent((envelope: StreamEnvelope) => {
      const { sessionId, event } = envelope;
      if (event.type === 'text-delta') {
        const existing = pending.get(sessionId);
        // A turn or round boundary reached the buffer without a structural
        // flush — apply the old text first so ordering is preserved, then
        // start a fresh entry for the new boundary.
        if (existing && (existing.turnId !== envelope.turnId || existing.round !== envelope.round)) {
          flushSession(sessionId);
        }
        const entry = pending.get(sessionId) ?? { turnId: envelope.turnId, round: envelope.round, text: '' };
        entry.text += event.text;
        pending.set(sessionId, entry);
        schedule();
      } else {
        // Structural (or terminal): flush this session's buffered text first,
        // then apply the event — ordering is preserved.
        flushSession(sessionId);
        apply(envelope);
      }
    });

    // Subscribed first, so nothing is missed between the snapshot and the
    // live events (the final `done`/DB row is authoritative for any gap).
    void useChatStore.getState().rehydrateTurns();

    return () => {
      off();
      if (frameId != null) cancelRaf(frameId);
      frameId = null;
      // Drain any still-pending text so nothing is lost on unmount.
      for (const sessionId of [...pending.keys()]) flushSession(sessionId);
    };
  }, []);
};