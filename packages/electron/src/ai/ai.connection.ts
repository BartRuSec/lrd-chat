import type { ConnectionState } from '../types.js';
import { isValidUrlFormat } from '@lrdchat/endpoint';
import { getModels } from './ai.probes.js';
import { getSettings, updateSettings } from '../settings/settings.js';
import { notifyChanged } from '../ipc/ipc.notify.js';

/**
 * The main process's OWNED connection state — whether the configured backend
 * is reachable and which models it reported. Moved here from the renderer's
 * `connectionStore` (derived state lives in main): every window reads the
 * same cached state, and the sequence token below — which discards a response
 * to a check that is no longer the most recently issued one — lives next to
 * the state it protects, where a per-component hook could not see it.
 */
let connectionState: ConnectionState = { status: 'disconnected', models: [] };

// Generation counter for checks — claimed BEFORE any await, so call order ==
// issue order. Covers overlapping checks (startup + settings write + manual
// refresh + post-error recheck) and an endpoint change mid-flight.
let connectionCheckSeq = 0;

const publishConnectionState = (): void => {
  // The state write just committed (synchronously) — tell every window its
  // copy may be stale.
  notifyChanged('models');
};

/**
 * The connection check — the renderer's old `checkBackendConnection` moved
 * verbatim: validate the URL (an invalid endpoint never reaches fetch), probe
 * `GET /models` via the plain-HTTP `getModels` probe, and persist
 * `selectedModel = models[0]` when none is selected — the selector's
 * display fallback must be persisted too, or the main process keeps '' and
 * has no model to send (the request is refused).
 *
 * Never throws — a probe failure settles the state to `disconnected` and is
 * itself the state windows observe.
 */
export const refreshConnectionState = async (): Promise<void> => {
  const seq = ++connectionCheckSeq;
  const settings = getSettings();
  if (!isValidUrlFormat(settings.apiEndpoint)) {
    connectionState = { status: 'disconnected', models: [] };
    publishConnectionState();
    return;
  }
  // The models stay visible during the probe — the UI shows a spinner over
  // the previous list, exactly like the old renderer-side check.
  connectionState = { status: 'connecting', models: connectionState.models };
  publishConnectionState();
  try {
    const models = await getModels();
    if (seq !== connectionCheckSeq) return; // superseded by a later check
    if (!settings.selectedModel && models.length > 0) {
      updateSettings({ selectedModel: models[0].id });
      // The plain write skips the channel wrapper's broadcast — the windows'
      // `selectedModel` copy is stale until this.
      notifyChanged('settings');
    }
    connectionState = { status: 'connected', models };
    publishConnectionState();
  } catch {
    if (seq !== connectionCheckSeq) return; // superseded by a later check
    connectionState = { status: 'disconnected', models: [] };
    publishConnectionState();
  }
};

/** Zero-arg read of the cached state — cheap, no probe. */
export const getConnectionState = (): ConnectionState => ({
  status: connectionState.status,
  models: [...connectionState.models],
});

/**
 * Triggers a fresh check and resolves with the state once it settles — the
 * explicit re-check (model selector's refresh, the not-connected hint's
 * retry, the endpoint-reset path). A superseded check resolves with the
 * NEWER check's state: latest issued wins.
 */
export const checkConnection = async (): Promise<ConnectionState> => {
  await refreshConnectionState();
  return getConnectionState();
};
