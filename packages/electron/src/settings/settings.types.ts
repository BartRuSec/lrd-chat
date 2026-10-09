import type { ApiType, EmbeddingsProvider } from '../types.js';
import {
  DEFAULT_API_ENDPOINT,
  DEFAULT_API_TYPE,
  DEFAULT_LOCAL_EMBEDDING_MODEL_ID,
  EMBEDDING_MATCH_FLOOR,
  EMBEDDING_MATCH_MARGIN,
} from '@lrd-chat/shared/constants';

/**
 * Every app setting the main process owns — the single source of truth.
 * `apiKey` is part of this shape only in memory: at rest it lives encrypted
 * in `apikey.enc` (safeStorage), never in `settings.json`, and
 * `getSettings()` merges it back in. The GUI re-exports this as its
 * `Settings` type — the fields live here, nowhere else.
 */
export interface AppSettings {
  apiEndpoint: string;
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
  selectedModel: string;
  /**
   * The backend's wire protocol. Defaults to `openai` (backward compatible);
   * legacy persisted settings without this field merge to `openai`.
   */
  apiType: ApiType;
  /**
   * Context window of the selected model, in tokens. The backend's /models
   * response does not report it, so without this the app assumes 8192 and
   * silently wastes most of a large-context model. Unset → DEFAULT_CONTEXT_TOKENS.
   */
  contextTokens?: number;
  /** Tell the model where an attached file is on disk. */
  exposeAttachmentPaths?: boolean;
  /** Whether the composer shows a per-message reasoning on/off toggle. No model-capability detection — sent regardless and ignored by models that don't reason. */
  reasoningControlEnabled?: boolean;
  /** Per-message reasoning on/off, remembered while reasoningControlEnabled is on. */
  reasoningEnabled?: boolean;
  /**
   * Optional bearer token / API key for hosted OpenAI-compatible backends.
   * Held in memory only; at rest it is encrypted with the OS keychain
   * (safeStorage) — never persisted to `settings.json`.
   */
  apiKey?: string;
  /**
   * Which embeddings backend category auto-classification uses. Default
   * `'local'` — a downloaded on-device model, zero chat-connection
   * dependency. `'api'` reuses the chat connection's endpoint/key with a
   * manually-typed model id (`embeddingsModel`) — only viable when
   * `apiType === 'openai'` (Anthropic has no embeddings API at all — see
   * `packages/electron/src/embeddings/embeddings.ts`'s `resolveEmbeddings`).
   */
  embeddingsProvider?: EmbeddingsProvider;
  /** 'local' mode: the curated model id to use — see `LOCAL_EMBEDDING_MODELS` in `@lrd-chat/shared/constants`. */
  localEmbeddingsModelId?: string;
  /**
   * 'api' mode: the manually-typed embedding model id (e.g.
   * 'text-embedding-3-small'). Empty/unset → API mode is a no-op.
   */
  embeddingsModel?: string;
  /** Overrides `EMBEDDING_MATCH_FLOOR` for auto-classification. Unset → the built-in default. */
  embeddingsMatchThreshold?: number;
  /** Overrides `EMBEDDING_MATCH_MARGIN` for auto-classification. Unset → the built-in default. */
  embeddingsMatchMargin?: number;
  /**
   * Master on/off for embedding-based auto-classification — both the automatic per-turn
   * classify and the "Autoclassify" button. Default `true`. Independent of, and layered on
   * top of, embeddings readiness — the combination the renderer reads is
   * `SettingsSnapshot.autoClassifyActive`.
   */
  autoClassifyEnabled?: boolean;
}

/**
 * The one place app defaults live — `settings.data.ts` feeds them to
 * electron-store (fresh installs + future-field merging), `resetSettings()`
 * writes them, and the GUI's "reset to defaults" button expects the same
 * values.
 */
/**
 * `AppSettings` plus live device state derived in the main process on every
 * `settings:*` response. Never persisted — `SETTING_KEYS` doesn't include it.
 */
export interface SettingsSnapshot extends AppSettings {
  /** Whether `localEmbeddingsModelId` is downloaded on disk. */
  localEmbeddingsModelReady: boolean;
  /**
   * Whether SOME embeddings backend is usable right now: the API provider
   * needs an OpenAI-type endpoint and a model name, the local provider needs
   * its model on disk. Drives whether `CategoryDialog`'s Auto-classify switch
   * is shown at all.
   */
  embeddingsReady: boolean;
  /**
   * Whether auto-classification is actually usable right now: the master
   * switch is on (or unset — default-on) AND `embeddingsReady`. Drives the
   * Sidebar's "Autoclassify" button and the per-category switch.
   */
  autoClassifyActive: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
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
