import { create } from 'zustand';
import type { Settings, EndpointCheckResult, Model, ConnectionStatus, ApiType } from '../types';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import { isValidUrlFormat } from '../utils/endpoint';

/**
 * The main process is the single owner of all settings (`settings.json` +
 * the encrypted `apikey.enc`); this store is a MIRROR of it — the same
 * pattern as `mcpStore`/`categoryStore`/`sessionStore`: load at startup via
 * IPC, every write round-trips through `settings:update` and the local
 * state is refreshed from the response. No `zustand` `persist`, no
 * `localStorage`.
 *
 * The initial field values are empty placeholders, NOT defaults — the
 * defaults live in the main process (`DEFAULT_SETTINGS`);
 * `loadSettings()` replaces them, and `settingsLoaded` tells effects
 * whether that has happened.
 */
const initialSettings: Settings = {
  apiEndpoint: '',
  systemPrompt: '',
  temperature: 0,
  maxTokens: 0,
  selectedModel: '',
  apiType: 'openai',
};

interface SettingsState extends Settings {
  models: Model[];
  /**
   * Centralized reachability indicator for the AI backend. Driven by
   * `checkBackendConnection()`; read by AppBarModelSelector for the 3-state
   * gate. Not a persisted preference — main-process state is the source of
   * truth for everything else.
   */
  connectionStatus: ConnectionStatus;
  /**
   * Flips to true once `loadSettings()` has resolved. Distinguishes "not
   * loaded yet" from "loaded" — the settings fields alone can't (the
   * initial state is an empty placeholder). Gates the App's startup effects
   * (connection check, local-embeddings readiness).
   */
  settingsLoaded: boolean;
  /**
   * Whether `localEmbeddingsModelId` is actually downloaded on disk — live
   * device state, not a user preference, so it's refreshed via
   * `refreshLocalEmbeddingsReadiness()` rather than loaded with the
   * settings. Read by `CategoryDialog` to decide whether to hide (not
   * disable) the Auto-classify switch.
   */
  localEmbeddingsModelReady: boolean;
  /** Re-checks `localEmbeddingsModelReady` against the currently-selected model — call after a download completes or the selected model changes. */
  refreshLocalEmbeddingsReadiness: () => Promise<void>;
  /** Loads the full settings from the main process via IPC. */
  loadSettings: () => Promise<void>;
  updateSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => Promise<void>;
  resetSettings: () => Promise<void>;
  switchModel: (model: string) => Promise<void>;
  testConnection: (apiEndpoint?: string, apiKey?: string, apiType?: ApiType) => Promise<EndpointCheckResult>;
  resetForEndpointSwitch: () => Promise<void>;
  /**
   * Canonical connectivity gate — single source of truth for the selector
   * and the not-connected hint. Reuses `getAvailableModels` IPC as a
   * side-effect-free probe (no model load/unload); zero-arg — the main
   * process reads its own apiEndpoint/apiKey/apiType.
   */
  checkBackendConnection: () => Promise<void>;
}

// Generation counter for `checkBackendConnection` — guards against
// *overlapping* calls (mount effect + manual refresh + post-error recheck can
// all fire close together with identical apiEndpoint/apiKey/apiType), not
// just the endpoint changing mid-flight. Without it, whichever
// request here resolves LAST wins even if it was issued FIRST, so a
// slower, stale response can clobber a newer, correct one.
let connectionCheckSeq = 0;

export const useSettingsStore = create<SettingsState>()(
  (set, get) => ({
    ...initialSettings,
    models: [],
    connectionStatus: 'disconnected',
    settingsLoaded: false,
    localEmbeddingsModelReady: false,

    refreshLocalEmbeddingsReadiness: async (): Promise<void> => {
      const electron = window.electron;
      const modelId = get().localEmbeddingsModelId;
      if (!electron || !modelId) {
        set({ localEmbeddingsModelReady: false });
        return;
      }
      try {
        const ready = await electron.isLocalEmbeddingModelReady(modelId);
        set({ localEmbeddingsModelReady: ready });
      } catch {
        set({ localEmbeddingsModelReady: false });
      }
    },

    loadSettings: async (): Promise<void> => {
      const electron = window.electron;
      try {
        if (electron) {
          const settings = await electron.getSettings();
          set({ ...settings });
        }
      } catch (e) {
        console.error('Failed to load settings:', e);
      } finally {
        set({ settingsLoaded: true });
      }
    },

    // The settings store round-trips every write through the main process
    // and refreshes the local state from the response — NOT optimistically.
    // Any future code that needs to change a persisted setting must call
    // this (or `electron.updateSettings`), never a bare `set`.
    updateSetting: async <K extends keyof Settings>(key: K, value: Settings[K]): Promise<void> => {
      const electron = window.electron;
      if (!electron) return;
      const result = await electron.updateSettings({ [key]: value } as Partial<Settings>);
      set(result);
    },

    resetSettings: async (): Promise<void> => {
      const electron = window.electron;
      if (!electron) return;
      const result = await electron.resetSettings();
      set({ ...result, localEmbeddingsModelReady: false });
    },

    // Persists through IPC — a bare local `set` would leave the main
    // process (and therefore the next `ai:stream`) on the OLD model.
    switchModel: async (model: string): Promise<void> => {
      const electron = window.electron;
      if (!electron) return;
      const result = await electron.updateSettings({ selectedModel: model });
      set(result);
    },

    // F4 — thin store wrapper. Returns the authoritative result for ALL
    // categorizable outcomes. Never rethrows on categorizable failures
    // (invalid-url/unreachable/auth-required/not-compatible). Stays
    // explicit-param: it probes UNSAVED draft values from the Settings
    // panel, before any settings:update.
    testConnection: async (apiEndpoint = DEFAULT_API_ENDPOINT, apiKey = '', apiType = get().apiType): Promise<EndpointCheckResult> => {
      const electron = window.electron;
      if (!electron) throw new Error('Electron API not available');
      return electron.testConnection(apiEndpoint, apiKey, apiType);
    },

    // Plan §3.5 — endpoint-switch clean reset. Uses DYNAMIC imports for both
    // cross-store reads to avoid static settingsStore↔chatStore↔sessionStore
    // cycles at module load (this store stays import-cycle-free).
    resetForEndpointSwitch: async (): Promise<void> => {
      const { useSessionStore } = await import('./sessionStore');
      const activeSessionId = useSessionStore.getState().activeSessionId;

      const { useChatStore } = await import('./chatStore');
      const cs = useChatStore.getState();

      // abortSession(activeSessionId) fires the backend abort AND settles the
      // in-flight sendMessage() Promise.race (superset of a raw abortStream).
      if (activeSessionId) {
        cs.abortSession(activeSessionId);
      }

      // `selectedModel: ''` must reach the main process — it is a persisted
      // setting, not transient UI state.
      const electron = window.electron;
      if (electron) {
        const result = await electron.updateSettings({ selectedModel: '' });
        set(result);
      }
      set({ connectionStatus: 'disconnected', models: [] });
    },

    // Canonical connectivity gate — reuses `getAvailableModels` as a
    // side-effect-free probe. Two guards protect against races: (1) a
    // sequence token discards any response to a call that is not the most
    // recently ISSUED one, whether or not endpoint/apiKey/apiType changed —
    // this is what protects against several overlapping calls (mount +
    // manual refresh + post-error recheck) reordering in flight; (2) the
    // endpoint/apiKey/apiType check additionally discards a response that
    // resolves after those values changed mid-flight.
    checkBackendConnection: async (): Promise<void> => {
      const { apiEndpoint, apiKey, apiType } = get();
      const electron = window.electron;
      if (!electron || !isValidUrlFormat(apiEndpoint)) {
        set({ connectionStatus: 'disconnected', models: [] });
        return;
      }
      const seq = ++connectionCheckSeq;
      set({ connectionStatus: 'connecting' });
      try {
        const models = await electron.getAvailableModels();
        if (seq !== connectionCheckSeq) return; // superseded by a later call
        if (get().apiEndpoint !== apiEndpoint || get().apiKey !== apiKey || get().apiType !== apiType) return;
        set({ connectionStatus: 'connected', models });
        // The selector displays the first model when none is selected — that
        // fallback must be persisted too, or the main process keeps '' and
        // has no model to send (the request is refused).
        if (!get().selectedModel && models.length > 0) {
          const result = await electron.updateSettings({ selectedModel: models[0].id });
          if (seq !== connectionCheckSeq) return;
          set(result);
        }
      } catch {
        if (seq !== connectionCheckSeq) return; // superseded by a later call
        if (get().apiEndpoint === apiEndpoint && get().apiKey === apiKey && get().apiType === apiType) {
          set({ connectionStatus: 'disconnected', models: [] });
        }
      }
    },
  })
);
