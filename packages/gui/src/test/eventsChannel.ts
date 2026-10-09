import type { DataChangedPayload } from '@lrd-chat/shared/constants';

// Test double for `utils/eventsChannel`. The module is mocked globally in
// `setup.ts`; a test installs the backend API surface it needs with
// `setEventsChannel({...})` instead of touching `window.electron`.
let channel: object = {};
const dataChangedListeners = new Set<(payload: DataChangedPayload) => void>();

export const setEventsChannel = (api: object): void => {
  // Every re-install starts with a clean push registry — the previous
  // install's subscriptions (hooks' `data:changed` listeners included) are
  // dead once the main process they talked to no longer exists.
  dataChangedListeners.clear();
  const { onDataChanged, ...rest } = api as { onDataChanged?: (cb: (payload: DataChangedPayload) => void) => () => void };
  channel = {
    ...rest,
    // Default push surface so the fetch hooks can subscribe; a test that
    // spies on the subscription itself passes its own `onDataChanged` and
    // it wins.
    onDataChanged:
      onDataChanged ??
      ((cb: (payload: DataChangedPayload) => void) => {
        dataChangedListeners.add(cb);
        return () => {
          dataChangedListeners.delete(cb);
        };
      }),
  };
};

/** Simulates the main process's `data:changed` broadcast reaching this window. */
export const emitDataChanged = (payload: DataChangedPayload): void => {
  dataChangedListeners.forEach((l) => l(payload));
};

export const currentEventsChannel = (): never => channel as never;
