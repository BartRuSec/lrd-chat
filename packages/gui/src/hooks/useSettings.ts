import { useSettingsStore } from '../stores/settingsStore';

export const useSettings = () => {
  const apiEndpoint = useSettingsStore((s) => s.apiEndpoint);
  const apiKey = useSettingsStore((s) => s.apiKey);
  const apiKeyLoaded = useSettingsStore((s) => s.apiKeyLoaded);
  const systemPrompt = useSettingsStore((s) => s.systemPrompt);
  const temperature = useSettingsStore((s) => s.temperature);
  const maxTokens = useSettingsStore((s) => s.maxTokens);
  const contextTokens = useSettingsStore((s) => s.contextTokens);
  const exposeAttachmentPaths = useSettingsStore((s) => s.exposeAttachmentPaths);
  const reasoningControlEnabled = useSettingsStore((s) => s.reasoningControlEnabled);
  const reasoningEnabled = useSettingsStore((s) => s.reasoningEnabled);
  const selectedModel = useSettingsStore((s) => s.selectedModel);
  const apiType = useSettingsStore((s) => s.apiType);
  const embeddingsProvider = useSettingsStore((s) => s.embeddingsProvider);
  const localEmbeddingsModelId = useSettingsStore((s) => s.localEmbeddingsModelId);
  const localEmbeddingsModelReady = useSettingsStore((s) => s.localEmbeddingsModelReady);
  const refreshLocalEmbeddingsReadiness = useSettingsStore((s) => s.refreshLocalEmbeddingsReadiness);
  const embeddingsModel = useSettingsStore((s) => s.embeddingsModel);
  const connectionStatus = useSettingsStore((s) => s.connectionStatus);
  const updateSetting = useSettingsStore((s) => s.updateSetting);
  const resetSettings = useSettingsStore((s) => s.resetSettings);
  const switchModel = useSettingsStore((s) => s.switchModel);
  const testConnection = useSettingsStore((s) => s.testConnection);
  const resetForEndpointSwitch = useSettingsStore((s) => s.resetForEndpointSwitch);
  const checkBackendConnection = useSettingsStore((s) => s.checkBackendConnection);

  return {
    apiEndpoint,
    apiKey,
    apiKeyLoaded,
    systemPrompt,
    temperature,
    maxTokens,
    contextTokens,
    exposeAttachmentPaths,
    reasoningControlEnabled,
    reasoningEnabled,
    selectedModel,
    apiType,
    embeddingsProvider,
    localEmbeddingsModelId,
    localEmbeddingsModelReady,
    refreshLocalEmbeddingsReadiness,
    embeddingsModel,
    connectionStatus,
    updateSetting,
    resetSettings,
    switchModel,
    testConnection,
    resetForEndpointSwitch,
    checkBackendConnection,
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
