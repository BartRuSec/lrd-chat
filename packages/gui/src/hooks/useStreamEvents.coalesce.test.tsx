import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import type { StreamEnvelope } from '@lrd-chat/shared/stream';
import { useStreamEvents } from './useStreamEvents';
import { setEventsChannel } from '../test/eventsChannel';

const applySpy = vi.hoisted(() => vi.fn());
const rehydrateSpy = vi.hoisted(() => vi.fn());

// The coalescer only reads `applyStreamEvent` off the store — mock the module
// so we can assert exactly which envelopes reach it (and in what order),
// without the real store's settle/finalize side effects.
vi.mock('../stores/chatStore', () => ({
  useChatStore: { getState: () => ({ applyStreamEvent: applySpy, rehydrateTurns: rehydrateSpy }) },
}));

let streamCallbacks: Array<(e: StreamEnvelope) => void> = [];
let rafCbs: Array<() => void> = [];

const Probe = () => {
  useStreamEvents();
  return null;
};

const flushFrame = () => {
  const cbs = rafCbs;
  rafCbs = [];
  if (cbs.length) act(() => { cbs.forEach((cb) => cb()); });
};
const send = (e: StreamEnvelope) => act(() => { streamCallbacks[0](e); });
const delta = (text: string): StreamEnvelope => ({ sessionId: 's1', turnId: 't1', round: 0, event: { type: 'text-delta', text } });

describe('useStreamEvents text-delta coalescing (F1.2)', () => {
  beforeEach(() => {
    applySpy.mockClear();
    rehydrateSpy.mockClear();
    streamCallbacks = [];
    rafCbs = [];
    // The coalescer reaches the backend only through eventsChannel(); install
    // a double that captures the stream subscription callback.
    setEventsChannel({
      onStreamEvent: (cb: (e: StreamEnvelope) => void) => {
        streamCallbacks.push(cb);
        return () => {};
      },
    });
    // Deterministic frame: capture the rAF callback instead of timing a real
    // 16ms tick.
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { rafCbs.push(cb); return rafCbs.length; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('picks up generations already running in the main process once subscribed (window opened mid-turn)', () => {
    render(<Probe />);
    expect(streamCallbacks).toHaveLength(1);
    expect(rehydrateSpy).toHaveBeenCalledTimes(1);
  });

  it('coalesces a burst of text deltas into one store update per frame', () => {
    render(<Probe />);
    expect(streamCallbacks.length).toBe(1);

    send(delta('He'));
    send(delta('llo'));
    send(delta('!'));
    // Buffered, not yet applied — the store update waits for the frame.
    expect(applySpy).not.toHaveBeenCalled();

    flushFrame();
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(applySpy).toHaveBeenCalledWith({
      sessionId: 's1',
      turnId: 't1',
      round: 0,
      event: { type: 'text-delta', text: 'Hello!' },
    });
  });

  it('applies buffered text before a structural event for the same session (ordering)', () => {
    render(<Probe />);
    send(delta('A'));
    send({
      sessionId: 's1',
      turnId: 't1',
      round: 0,
      event: { type: 'tool-call', callId: 'c1', toolName: 'weather', serverName: 'mcp' },
    });

    // The text is flushed synchronously ahead of the tool-call — no frame tick.
    expect(applySpy).toHaveBeenCalledTimes(2);
    expect(applySpy.mock.calls[0][0]).toEqual({
      sessionId: 's1',
      turnId: 't1',
      round: 0,
      event: { type: 'text-delta', text: 'A' },
    });
    expect(applySpy.mock.calls[1][0]).toEqual({
      sessionId: 's1',
      turnId: 't1',
      round: 0,
      event: { type: 'tool-call', callId: 'c1', toolName: 'weather', serverName: 'mcp' },
    });
  });

  it('emits one update per frame — deltas in different frames are not merged', () => {
    render(<Probe />);
    send(delta('1'));
    flushFrame();
    send(delta('2'));
    flushFrame();

    expect(applySpy).toHaveBeenCalledTimes(2);
    expect(applySpy.mock.calls[0][0].event).toEqual({ type: 'text-delta', text: '1' });
    expect(applySpy.mock.calls[1][0].event).toEqual({ type: 'text-delta', text: '2' });
  });

  it('drains any pending text on unmount so nothing is lost', () => {
    const { unmount } = render(<Probe />);
    send(delta('Bye'));
    unmount();

    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(applySpy).toHaveBeenCalledWith({
      sessionId: 's1',
      turnId: 't1',
      round: 0,
      event: { type: 'text-delta', text: 'Bye' },
    });
  });
});