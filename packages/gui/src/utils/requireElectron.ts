import type { LRDChatAPI } from '../types';

/**
 * Narrows the optional `window.electron` to the full API, throwing when the
 * app is running outside Electron. Call it fresh inside each function/action
 * body — never hoist the result to module scope: tests stub the global after
 * import, so a captured value would be stale.
 */
export const requireElectron = (): LRDChatAPI => {
  const electron = window.electron;
  if (!electron) {
    throw new Error(
      'LRD Chat: Electron API not available. This app requires Electron to run. ' +
      'Start with: pnpm dev (runs both GUI + Electron)'
    );
  }
  return electron;
};
