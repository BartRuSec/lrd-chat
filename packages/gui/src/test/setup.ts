import '@testing-library/jest-dom/vitest';
import { vi } from 'vitest';

// The GUI reaches the backend only through `eventsChannel()`; tests swap in
// their own API via `setEventsChannel` (see ./eventsChannel).
vi.mock('../utils/eventsChannel', async () => {
  const { currentEventsChannel } = await import('./eventsChannel');
  return {
    eventsChannel: currentEventsChannel,
    // Same shape as the real `subscribeDataChanged`: routes through the
    // installed double's push surface (the double defaults one when the test
    // didn't pass its own), no-op unsubscribe for a bare double.
    subscribeDataChanged: (cb: (payload: unknown) => void): (() => void) => {
      const channel = currentEventsChannel() as { onDataChanged?: (cb: (payload: unknown) => void) => () => void };
      if (typeof channel.onDataChanged !== 'function') return () => {};
      return channel.onDataChanged(cb);
    },
  };
});

// Mock localStorage for zustand persist middleware
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] || null,
    setItem: (key: string, value: string) => {
      store[key] = value;
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
  };
})();

Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageMock,
  writable: true,
});

// jsdom has no Clipboard API — provide a no-op so components can call it;
// individual tests spy on `writeText` when they assert on the copied text.
Object.defineProperty(globalThis.navigator, 'clipboard', {
  value: {
    writeText: () => Promise.resolve(),
  },
  writable: true,
  configurable: true,
});

// jsdom has no layout engine, so `Range` doesn't implement client-rect
// measurement — CodeMirror (used by `CodeEditor`) calls this on every
// animation-frame remeasure. Stub it to an empty rect list rather than throw.
if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
}
if (!Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}
