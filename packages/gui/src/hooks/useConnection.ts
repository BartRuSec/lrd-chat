import { useCallback, useEffect, useState } from 'react';
import type { ConnectionState } from '../types';
import { eventsChannel, subscribeDataChanged } from '../utils/eventsChannel';

/**
 * The main process's OWNED backend connection state — which models the
 * configured endpoint reported and whether it is reachable. Each mounted
 * `useConnection` keeps plain component state: read `ai:connectionState` on
 * mount, re-read on the main process's `data:changed` broadcast (domain
 * `models`). The check itself runs in the main process — startup, a
 * connection-relevant settings write, a stream error, or an explicit
 * `checkConnection` — so nothing here probes; a failed read keeps the
 * previous value rather than blanking a populated selector.
 */

const fetchConnectionState = async (): Promise<ConnectionState> =>
  eventsChannel().getConnectionState();

/**
 * Triggers a fresh backend probe in the main process and resolves with the
 * state once it settles — the explicit re-check (model selector's refresh,
 * the not-connected hint's retry, the endpoint-reset path).
 */
export const checkConnection = async (): Promise<ConnectionState> =>
  eventsChannel().checkConnection();

export const useConnection = () => {
  const [state, setState] = useState<ConnectionState | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback((): Promise<void> =>
    fetchConnectionState()
      .then((next) => setState(next))
      .catch((e: unknown) => console.error('Failed to load connection state from main process:', e))
      .then(() => setLoaded(true)), []);

  useEffect(() => {
    void load();
    return subscribeDataChanged((payload) => {
      if (payload.domain === 'models') void load();
    });
  }, [load]);

  return {
    /** The backend's reachability — `disconnected` before the first read lands. */
    status: state?.status ?? 'disconnected',
    /** The models the backend last reported — empty until it answers. */
    models: state?.models ?? [],
    isLoading: !loaded,
    load,
  };
};
