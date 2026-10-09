import { BrowserWindow } from 'electron';
import { DATA_CHANGED_CHANNEL, type DataChangedDomain, type DataChangedPayload } from '@lrd-chat/shared/constants';

/**
 * Broadcasts a `data:changed` event to EVERY open window after a write to a
 * backend-owned domain — the one push channel by which all renderer read
 * caches (the TanStack Query caches — `useSessions`, `useMessages` — and the
 * plain-hook caches) learn their copy may be stale.
 *
 * Called from the business modules' channel wrappers AFTER the write has
 * fully committed — synchronously, before the wrapper returns. Emitting
 * earlier would let a renderer's refresh-read race the write and cache a
 * stale value.
 *
 * Fire-and-forget: a destroyed webContents (a window closing mid-quit) is
 * skipped, and no window's push can fail or delay the write's own IPC reply.
 */
export const notifyChanged = (domain: DataChangedDomain, sessionId?: string): void => {
  const payload: DataChangedPayload = sessionId ? { domain, sessionId } : { domain };
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) {
      win.webContents.send(DATA_CHANGED_CHANNEL, payload);
    }
  }
};
