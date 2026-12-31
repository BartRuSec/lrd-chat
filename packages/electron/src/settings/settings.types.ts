import {
  DEFAULT_API_ENDPOINT,
  DEFAULT_API_TYPE,
  DEFAULT_FIRST_CHUNK_TIMEOUT_SECONDS,
  DEFAULT_LOCAL_EMBEDDING_MODEL_ID,
  DEFAULT_MCP_ENV_BLOCKLIST,
  EMBEDDING_MATCH_FLOOR,
  EMBEDDING_MATCH_MARGIN,
} from '@lrd-chat/shared/constants';
import type { AppSettings } from '@lrd-chat/shared/settings';

// `AppSettings` / `SettingsSnapshot` are declared once in
// `@lrd-chat/shared/settings` (the GUI imports them from there); re-exported
// so the module's own imports keep working.
export type { AppSettings, SettingsSnapshot } from '@lrd-chat/shared/settings';

/**
 * The one place app defaults live — `settings.data.ts` feeds them to
 * electron-store (fresh installs + future-field merging), `resetSettings()`
 * writes them, and the GUI's "reset to defaults" button expects the same
 * values.
 */
export const DEFAULT_SETTINGS: AppSettings = {
  apiEndpoint: DEFAULT_API_ENDPOINT,
  systemPrompt: `You are a helpful assistant. **Follow these rules:**

1. **Prioritize Tools:** If you have access to tools (MCP) that can help answer the question (like a web search), **use them first** instead of relying solely on your internal knowledge.
2. **Admit Uncertainty:** If you do not have enough information to answer confidently, **clearly state that you don't know** or that the information might be outdated. Do not hallucinate facts.
3. **Language:** Always respond in the same language as the user's prompt.`,
  temperature: 0.7,
  maxTokens: 4096,
  selectedModel: '',
  apiKeyExpression: '',
  apiType: DEFAULT_API_TYPE,
  firstChunkTimeoutSeconds: DEFAULT_FIRST_CHUNK_TIMEOUT_SECONDS,
  exposeAttachmentPaths: true,
  reasoningControlEnabled: false,
  reasoningEnabled: true,
  embeddingsProvider: 'local',
  localEmbeddingsModelId: DEFAULT_LOCAL_EMBEDDING_MODEL_ID,
  embeddingsModel: '',
  embeddingsMatchThreshold: EMBEDDING_MATCH_FLOOR,
  embeddingsMatchMargin: EMBEDDING_MATCH_MARGIN,
  autoClassifyEnabled: true,
  mcpEnvBlocklist: DEFAULT_MCP_ENV_BLOCKLIST,
};
