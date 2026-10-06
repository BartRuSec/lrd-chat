import { useSyncExternalStore } from 'react';
import type { Settings, SettingsSnapshot } from '../types';

/**
 * Read/write access to the settings the main process owns. NOT a zustand
 * store: the main process is the single source of truth, so this keeps only a
 * module-level copy of its last response (shared by every consumer so they
 * never drift) — no initial values, no defaults, no persistence. Every write
 * round-trips through `settings:update` and replaces the copy with the
 * response; nothing is optimistic.
 *
 * The response is a `SettingsSnapshot`: the settings plus
 * `localEmbeddingsModelReady`, derived by the main process, so the model id
 * and whether that model is on disk always arrive together.
 *
 * Non-React callers (stores) use the exported `fetchSettings` /
 * `updateBackendSettings` instead of reading a cached copy.
 */

interface BackendSettingsState {
  settings: SettingsSnapshot | null;
  loaded: boolean;
}

let state: BackendSettingsState = { settings: null, loaded: false };
let loading: Promise<SettingsSnapshot | null> | null = null;
const listeners = new Set<() => void>();

const publish = (settings: SettingsSnapshot | null): void => {
  state = { settings: settings ?? state.settings, loaded: true };
  listeners.forEach((l) => l());
};

/** Fetches the current settings from the main process and shares them with every consumer. */
export const fetchSettings = async (): Promise<SettingsSnapshot | null> => {
  const electron = window.electron;
  if (!electron) {
    publish(null);
    return null;
  }
  try {
    const settings = await electron.getSettings();
    publish(settings);
    return settings;
  } catch (e) {
    console.error('Failed to load settings:', e);
    publish(null);
    return state.settings;
  }
};

/** Writes a partial through the main process; resolves with the fresh snapshot. */
export const updateBackendSettings = async (partial: Partial<Settings>): Promise<SettingsSnapshot | null> => {
  const electron = window.electron;
  if (!electron) return null;
  const settings = await electron.updateSettings(partial);
  publish(settings);
  return settings;
};

export const resetBackendSettings = async (): Promise<SettingsSnapshot | null> => {
  const electron = window.electron;
  if (!electron) return null;
  const settings = await electron.resetSettings();
  publish(settings);
  return settings;
};

const ensureLoaded = (): void => {
  if (state.loaded || loading) return;
  loading = fetchSettings().finally(() => {
    loading = null;
  });
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  ensureLoaded();
  return () => listeners.delete(listener);
};

const getSnapshot = (): BackendSettingsState => state;

export const useBackendSettings = () => {
  const { settings, loaded } = useSyncExternalStore(subscribe, getSnapshot);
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
    refresh: async (): Promise<void> => {
      await fetchSettings();
    },
  };
};

/** Test-only: drops the shared copy so tests start unloaded. */
export const __resetBackendSettingsForTests = (): void => {
  state = { settings: null, loaded: false };
  loading = null;
  listeners.forEach((l) => l());
};

/** Test-only: merges `partial` over the current snapshot (or an empty one) and marks it loaded, without touching IPC. */
export const __seedBackendSettingsForTests = (partial: Partial<SettingsSnapshot>): void => {
  const base: SettingsSnapshot = state.settings ?? {
    apiEndpoint: '',
    systemPrompt: '',
    temperature: 0,
    maxTokens: 0,
    selectedModel: '',
    apiType: 'openai',
    localEmbeddingsModelReady: false,
  };
  publish({ ...base, ...partial });
};
