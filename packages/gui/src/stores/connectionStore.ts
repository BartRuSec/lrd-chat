import { create } from 'zustand';
import type { EndpointCheckResult, Model, ConnectionStatus, ApiType } from '../types';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import { isValidUrlFormat } from '../utils/endpoint';
import { fetchSettings, updateBackendSettings } from '../hooks/useBackendSettings';

/**
 * Transient renderer state about the AI backend: which models it reported and
 * whether it is reachable. NOT settings — those are owned by the main process
 * and read through `useBackendSettings`; this store only holds what the
 * renderer itself observed and writes settings back via `updateBackendSettings`.
 */
interface ConnectionState {
  models: Model[];
  /**
   * Centralized reachability indicator for the AI backend. Driven by
   * `checkBackendConnection()`; read by AppBarModelSelector for the 3-state gate.
   */
  connectionStatus: ConnectionStatus;
  /** Persists through IPC — a bare local change would leave the main process (and the next `ai:stream`) on the OLD model. */
  switchModel: (model: string) => Promise<void>;
  /**
   * Returns the authoritative result for ALL categorizable outcomes; never
   * rethrows on categorizable failures (invalid-url/unreachable/auth-required/
   * not-compatible). Stays explicit-param: it probes UNSAVED draft values from
   * the Settings panel, before any settings:update.
   */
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

// Generation counter for `checkBackendConnection` — a sequence token discards
// any response to a call that is not the most recently ISSUED one. Covers
// overlapping calls (mount effect + manual refresh + post-error recheck) and
// an endpoint change mid-flight (the App effect re-runs the check on every
// change, and `resetForEndpointSwitch` bumps it too).
let connectionCheckSeq = 0;

export const useConnectionStore = create<ConnectionState>()((set) => ({
  models: [],
  connectionStatus: 'disconnected',

  switchModel: async (model: string): Promise<void> => {
    await updateBackendSettings({ selectedModel: model });
  },

  testConnection: async (apiEndpoint = DEFAULT_API_ENDPOINT, apiKey = '', apiType): Promise<EndpointCheckResult> => {
    const electron = window.electron;
    if (!electron) throw new Error('Electron API not available');
    return electron.testConnection(apiEndpoint, apiKey, apiType ?? (await fetchSettings())?.apiType ?? 'openai');
  },

  // Plan §3.5 — endpoint-switch clean reset. Uses DYNAMIC imports for both
  // cross-store reads to avoid static connectionStore↔chatStore↔sessionStore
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

    // Invalidate any in-flight connection check for the old endpoint.
    connectionCheckSeq++;
    // `selectedModel: ''` must reach the main process — it is a persisted
    // setting, not transient UI state.
    await updateBackendSettings({ selectedModel: '' });
    set({ connectionStatus: 'disconnected', models: [] });
  },

  checkBackendConnection: async (): Promise<void> => {
    // Claim the sequence number BEFORE any await, so call order == issue order.
    const seq = ++connectionCheckSeq;
    const electron = window.electron;
    const settings = await fetchSettings();
    if (seq !== connectionCheckSeq) return; // superseded while reading settings
    if (!electron || !settings || !isValidUrlFormat(settings.apiEndpoint)) {
      set({ connectionStatus: 'disconnected', models: [] });
      return;
    }
    set({ connectionStatus: 'connecting' });
    try {
      const models = await electron.getAvailableModels();
      if (seq !== connectionCheckSeq) return; // superseded by a later call
      set({ connectionStatus: 'connected', models });
      // The selector displays the first model when none is selected — that
      // fallback must be persisted too, or the main process keeps '' and
      // has no model to send (the request is refused).
      if (!settings.selectedModel && models.length > 0) {
        await updateBackendSettings({ selectedModel: models[0].id });
      }
    } catch {
      if (seq !== connectionCheckSeq) return; // superseded by a later call
      set({ connectionStatus: 'disconnected', models: [] });
    }
  },
}));
