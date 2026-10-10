import { BrowserWindow } from 'electron';
import { DATA_CHANGED_CHANNEL, type DataChangedDomain, type DataChangedPayload } from '@lrd-chat/shared/constants';

/**
 * The one push channel by which all renderer read caches (the TanStack
 * Query caches — `useSessions`, `useMessages` — and the plain-hook caches)
 * learn their copy may be stale after a write to a backend-owned domain.
 *
 * Business modules depend on this interface, not on Electron — the concrete
 * `BrowserWindow` implementation lives in this leaf and is installed by
 * `main.ts` at startup (F4.2b), which keeps the modules free of `ipc/` and
 * of `BrowserWindow` (the notifier used to sit in `ipc/ipc.notify.ts`,
 * coupling every business module to the IPC layer).
 */
export interface Notifier {
  /**
   * Broadcasts a `data:changed` event to EVERY open window after a write to
   * a backend-owned domain.
   *
   * Called from the business modules AFTER the write has fully committed —
   * synchronously, before the channel wrapper returns. Emitting earlier
   * would let a renderer's refresh-read race the write and cache a stale
   * value.
   */
  notifyChanged(domain: DataChangedDomain, sessionId?: string): void;
}

/**
 * The singleton every business module calls after a write commits — the
 * same import every other business module has.
 *
 * The default is a no-op: unit tests (and the startup-recovery path, which
 * runs before the first window exists) see no broadcasts rather than a
 * crash. `main.ts` installs the concrete implementation once at startup,
 * before any write can commit.
 */
export const notifier: Notifier = {
  notifyChanged: (): void => {},
};

/**
 * Install the concrete notifier — called exactly once from `main.ts` at
 * startup, before `registerAllHandlers()`, so the very first `data:changed`
 * broadcast already reaches a real implementation.
 */
export const registerConcreteNotifier = (n: Notifier): void => {
  notifier.notifyChanged = n.notifyChanged;
};

/**
 * The concrete `BrowserWindow` implementation (moved verbatim from
 * `ipc/ipc.notify.ts`).
 *
 * Fire-and-forget: a destroyed webContents (a window closing mid-quit) is
 * skipped, and no window's push can fail or delay the write's own IPC reply.
 */
export const createBrowserWindowNotifier = (): Notifier => ({
  notifyChanged: (domain: DataChangedDomain, sessionId?: string): void => {
    const payload: DataChangedPayload = sessionId ? { domain, sessionId } : { domain };
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.webContents.isDestroyed()) {
        win.webContents.send(DATA_CHANGED_CHANNEL, payload);
      }
    }
  },
});