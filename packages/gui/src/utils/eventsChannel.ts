import type { DataChangedPayload } from '@lrd-chat/shared/constants';
import type { LRDChatAPI } from '../types';

/**
 * Narrows the optional `window.electron` to the full API, throwing when the
 * app is running outside Electron. Call it fresh inside each function/action
 * body — never hoist the result to module scope: tests stub the global after
 * import, so a captured value would be stale.
 */
export const eventsChannel = (): LRDChatAPI => {
  const channel = window.electron;
  if (!channel) {
    throw new Error(
      'LRD Chat: Electron API not available. This app requires Electron to run. ' +
      'Start with: pnpm dev (runs both GUI + Electron)'
    );
  }
  return channel;
};

/**
 * Subscribes to the main process's `data:changed` broadcast and returns the
 * unsubscribe function. The optional push surface is guarded here — a bare
 * test double without `onDataChanged` gets a no-op unsubscribe — so hooks
 * don't each repeat the check.
 */
export const subscribeDataChanged = (cb: (payload: DataChangedPayload) => void): (() => void) => {
  const channel = eventsChannel();
  if (typeof channel.onDataChanged !== 'function') return () => {};
  return channel.onDataChanged(cb);
};
