import { useBackendSettings } from './useBackendSettings';
import type { SettingsSnapshot } from '../types';

/**
 * Placeholder shown by consumers BEFORE the main process has answered (gate
 * on `settingsLoaded`). Empty values, not defaults — the defaults live in the
 * main process (`DEFAULT_SETTINGS`).
 */
const UNLOADED: SettingsSnapshot = {
  apiEndpoint: '',
  systemPrompt: '',
  temperature: 0,
  maxTokens: 0,
  selectedModel: '',
  apiType: 'openai',
  localEmbeddingsModelReady: false,
};

/**
 * Facade over the backend-owned settings (`useBackendSettings`) — spreads the
 * snapshot (or the UNLOADED placeholders) so consumers can destructure fields
 * directly. Connection state is NOT part of this: it is a main-process-owned
 * domain now, read through `useConnection` (`hooks/useConnection.ts`).
 */
export const useSettings = () => {
  const { settings, loaded, update, reset, refresh } = useBackendSettings();

  return {
    /** The raw snapshot — `null` until the first response lands; consumers that seed `useState` from it must gate on `settingsLoaded` first. */
    settings,
    ...(settings ?? UNLOADED),
    settingsLoaded: loaded,
    updateSetting: update,
    resetSettings: reset,
    refreshSettings: refresh,
  };
};

/**
 * Whether SOME embeddings backend is currently usable — drives whether
 * `CategoryDialog`'s Auto-classify switch is shown at all (hidden, not
 * disabled, when this is false; the user's explicit correction over a
 * disabled-with-tooltip control).
 */
export const isEmbeddingsReady = (settings: {
  embeddingsProvider?: 'local' | 'api';
  localEmbeddingsModelReady: boolean;
  apiType: 'openai' | 'anthropic';
  embeddingsModel?: string;
}): boolean =>
  settings.embeddingsProvider === 'api'
    ? settings.apiType === 'openai' && Boolean(settings.embeddingsModel?.trim())
    : settings.localEmbeddingsModelReady;

/**
 * Whether auto-classification is actually usable RIGHT NOW — the master switch is on (or
 * unset, default-on) AND some embeddings backend is ready. Drives whether the Sidebar's
 * "Autoclassify" button and `CategoryDialog`'s per-category switch show at all. A stored
 * `autoClassifyEnabled: true` with no embeddings configured still reads as off here — the
 * master switch itself is shown disabled (not hidden) in that case, since it lives inside
 * the embeddings settings section where the fix is right there.
 */
export const isAutoClassifyEnabled = (settings: {
  autoClassifyEnabled?: boolean;
  embeddingsProvider?: 'local' | 'api';
  localEmbeddingsModelReady: boolean;
  apiType: 'openai' | 'anthropic';
  embeddingsModel?: string;
}): boolean => settings.autoClassifyEnabled !== false && isEmbeddingsReady(settings);
