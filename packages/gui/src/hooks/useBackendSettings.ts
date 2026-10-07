import { useCallback, useEffect, useState } from 'react';
import type { Settings, SettingsSnapshot } from '../types';
import { eventsChannel, subscribeDataChanged } from '../utils/eventsChannel';

/**
 * Read/write access to the settings the main process owns — NOT a zustand
 * store and NOT a shared cache: the main process is the single source of
 * truth, and each mounted `useBackendSettings` keeps plain component state —
 * fetch `settings:get` on mount, re-fetch on the main process's
 * `data:changed` broadcast (domain `settings`). Every write round-trips
 * through `settings:update` / `settings:reset` and patches nothing locally;
 * the broadcast is what re-reads the views. Nothing is optimistic.
 *
 * The response is a `SettingsSnapshot`: the settings plus
 * `localEmbeddingsModelReady`, derived by the main process, so the model id
 * and whether that model is on disk always arrive together.
 *
 * Non-React callers (stores) use `fetchSettings` / `updateBackendSettings` —
 * plain IPC, no state.
 */

/**
 * Reads the current settings from the main process. Non-throwing for the
 * non-React read path: a failed read resolves `null` (and logs) — the caller
 * degrades (no endpoint, no apiType) instead of rejecting.
 */
export const fetchSettings = async (): Promise<SettingsSnapshot | null> => {
  try {
    return await eventsChannel().getSettings();
  } catch (e) {
    console.error('Failed to load settings from main process:', e);
    return null;
  }
};

/**
 * Writes a partial through the main process. The main process's
 * `data:changed` broadcast re-reads the mounted views; resolves with the
 * write's own response (always fresh — the main process computes it after
 * the commit).
 */
export const updateBackendSettings = async (partial: Partial<Settings>): Promise<SettingsSnapshot> =>
  eventsChannel().updateSettings(partial);

/** Restores the defaults through the main process; see `updateBackendSettings` for the refresh path. */
const resetBackendSettings = async (): Promise<SettingsSnapshot> => eventsChannel().resetSettings();

export const useBackendSettings = () => {
  const [settings, setSettings] = useState<SettingsSnapshot | null>(null);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback((): Promise<void> =>
    fetchSettings().then((next) => {
      if (next) setSettings(next); // a failed read keeps the previous value — it must never blank a populated view
      setLoaded(true);
    }), []);

  useEffect(() => {
    void refresh();
    return subscribeDataChanged((payload) => {
      if (payload.domain === 'settings') void refresh();
    });
  }, [refresh]);

  return {
    /** `null` until the first response from the main process lands. */
    settings,
    loaded,
    update: async <K extends keyof Settings>(key: K, value: Settings[K]): Promise<void> => {
      await updateBackendSettings({ [key]: value } as Partial<Settings>);
    },
    reset: async (): Promise<void> => {
      await resetBackendSettings();
    },
    /** Re-reads from the main process — call after something outside `settings:*` changed derived state (model downloaded/deleted). */
    refresh,
  };
};
