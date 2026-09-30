import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Settings, EndpointCheckResult, Model, ConnectionStatus, ApiType } from '../types';
import { DEFAULT_API_ENDPOINT, DEFAULT_API_TYPE, DEFAULT_LOCAL_EMBEDDING_MODEL_ID, EMBEDDING_MATCH_FLOOR, EMBEDDING_MATCH_MARGIN } from '@lrdchat/constants';
import { isValidUrlFormat } from '../utils/endpoint';

const defaultSettings: Settings = {
  // Canonical default — matches SettingsPanel's reset-to-default button and
  // the shared constant. (Previously a stray per-developer "mac-studio" value.)
  apiEndpoint: DEFAULT_API_ENDPOINT,
  systemPrompt: `You are a helpful assistant. **Follow these rules:**

1. **Prioritize Tools:** If you have access to tools (MCP) that can help answer the question (like a web search), **use them first** instead of relying solely on your internal knowledge.
2. **Admit Uncertainty:** If you do not have enough information to answer confidently, **clearly state that you don't know** or that the information might be outdated. Do not hallucinate facts.
3. **Language:** Always respond in the same language as the user's prompt.`,
  temperature: 0.7,
  maxTokens: 4096,
  selectedModel: '',
  apiType: DEFAULT_API_TYPE,
  exposeAttachmentPaths: true,
  reasoningControlEnabled: false,
  reasoningEnabled: true,
  embeddingsProvider: 'local',
  localEmbeddingsModelId: DEFAULT_LOCAL_EMBEDDING_MODEL_ID,
  embeddingsModel: '',
  embeddingsMatchThreshold: EMBEDDING_MATCH_FLOOR,
  embeddingsMatchMargin: EMBEDDING_MATCH_MARGIN,
  autoClassifyEnabled: true,
};

interface SettingsState extends Settings {
  models: Model[];
  /**
   * Centralized reachability indicator for the AI backend. Driven by
   * `checkBackendConnection()`; read by AppBarModelSelector for the 3-state
   * gate. Not persisted (excluded via `partialize`).
   */
  connectionStatus: ConnectionStatus;
  /**
   * Flips to true once `loadStoredApiKey()` has resolved (whether or not a
   * key was found). Distinguishes "not loaded yet" from "loaded, no key" —
   * `apiKey` alone can't, since both states are falsy.
   */
  apiKeyLoaded: boolean;
  /**
   * Whether `localEmbeddingsModelId` is actually downloaded on disk — live
   * device state, not a user preference, so it's excluded from `partialize`
   * and refreshed via `refreshLocalEmbeddingsReadiness()` rather than
   * persisted. Read by `CategoryDialog` to decide whether to hide (not
   * disable) the Auto-classify switch.
   */
  localEmbeddingsModelReady: boolean;
  /** Re-checks `localEmbeddingsModelReady` against the currently-selected model — call after a download completes or the selected model changes. */
  refreshLocalEmbeddingsReadiness: () => Promise<void>;
  updateSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  resetSettings: () => void;
  /** Restore the encrypted-at-rest API key (OS keychain) into memory at startup. */
  loadStoredApiKey: () => Promise<void>;
  switchModel: (model: string) => void;
  testConnection: (apiEndpoint?: string, apiKey?: string, apiType?: ApiType) => Promise<EndpointCheckResult>;
  resetForEndpointSwitch: () => Promise<void>;
  /**
   * Canonical connectivity gate — single source of truth for the selector and
   * the not-connected hint. Reuses `getAvailableModels` IPC as a
   * side-effect-free probe (no model load/unload).
   */
  checkBackendConnection: () => Promise<void>;
}

// Generation counter for `checkBackendConnection` — guards against
// *overlapping* calls (mount effect + manual refresh + post-error recheck can
// all fire close together with identical apiEndpoint/apiKey/apiType), not
// just against the endpoint changing mid-flight. Without it, whichever
// request happens to resolve LAST wins even if it was issued FIRST, so a
// slower, stale response can clobber a newer, correct one.
let connectionCheckSeq = 0;

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      ...defaultSettings,
      models: [],
      connectionStatus: 'disconnected',
      apiKeyLoaded: false,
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

      updateSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => {
        set({ [key]: value });
        // The API key is encrypted at rest via safeStorage — never localStorage.
        if (key === 'apiKey') {
          const electron = window.electron;
          if (electron) {
            electron.saveApiKey((value as string | undefined) ?? '').catch((e) => {
              console.error('Failed to save API key:', e);
            });
          }
        }
      },

      resetSettings: () => {
        set({ ...defaultSettings, apiKey: undefined, localEmbeddingsModelReady: false });
        const electron = window.electron;
        if (electron) {
          electron.saveApiKey('').catch((e) => {
            console.error('Failed to clear API key:', e);
          });
        }
      },

      loadStoredApiKey: async () => {
        const electron = window.electron;
        if (!electron) {
          set({ apiKeyLoaded: true });
          return;
        }
        try {
          const stored = await electron.loadApiKey();
          // Only populate when the user hasn't already entered a key.
          if (stored && !get().apiKey) {
            set({ apiKey: stored });
          }
        } catch (e) {
          console.error('Failed to load stored API key:', e);
        } finally {
          set({ apiKeyLoaded: true });
        }
      },

      // Pure state toggle — model management (load/unload) has been removed;
      // the backend serves whichever model the selector picks per request.
      switchModel: (model: string) => {
        set({ selectedModel: model });
      },

      // F4 — thin store wrapper. Returns the authoritative result for ALL
      // categorizable outcomes. Never rethrows on categorizable failures
      // (invalid-url/unreachable/auth-required/not-compatible).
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
        cs.clearChat(activeSessionId ?? undefined); // reset display/streaming state
        set({ selectedModel: '', connectionStatus: 'disconnected' });
      },

      // Canonical connectivity gate — reuses `getAvailableModels` as a
      // side-effect-free probe. Two guards protect against races: (1) a
      // sequence token discards any response to a call that isn't the most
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
          const models = await electron.getAvailableModels(apiEndpoint, apiKey, apiType);
          if (seq !== connectionCheckSeq) return; // superseded by a later call
          if (get().apiEndpoint !== apiEndpoint || get().apiKey !== apiKey || get().apiType !== apiType) return;
          set({ connectionStatus: 'connected', models, selectedModel: get().selectedModel || (models.length > 0 ? models[0].id : '') });
        } catch {
          if (seq !== connectionCheckSeq) return; // superseded by a later call
          if (get().apiEndpoint === apiEndpoint && get().apiKey === apiKey && get().apiType === apiType) {
            set({ connectionStatus: 'disconnected', models: [] });
          }
        }
      },
    }),
    {
      name: 'lrd-chat-settings',
      // apiKey is intentionally NOT persisted here — it lives encrypted in the
      // OS keychain (safeStorage) and is restored by loadStoredApiKey().
      partialize: (s) => ({
        apiEndpoint: s.apiEndpoint,
        systemPrompt: s.systemPrompt,
        temperature: s.temperature,
        maxTokens: s.maxTokens,
        selectedModel: s.selectedModel,
        apiType: s.apiType,
        contextTokens: s.contextTokens,
        exposeAttachmentPaths: s.exposeAttachmentPaths,
        reasoningControlEnabled: s.reasoningControlEnabled,
        reasoningEnabled: s.reasoningEnabled,
        embeddingsProvider: s.embeddingsProvider,
        localEmbeddingsModelId: s.localEmbeddingsModelId,
        embeddingsModel: s.embeddingsModel,
        embeddingsMatchThreshold: s.embeddingsMatchThreshold,
        embeddingsMatchMargin: s.embeddingsMatchMargin,
        autoClassifyEnabled: s.autoClassifyEnabled,
      }),
    }
  )
);
