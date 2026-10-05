import { useSettingsStore } from '../stores/settingsStore';

export const useSettings = () => {
  const apiEndpoint = useSettingsStore((s) => s.apiEndpoint);
  const apiKey = useSettingsStore((s) => s.apiKey);
  const settingsLoaded = useSettingsStore((s) => s.settingsLoaded);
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
  const embeddingsMatchThreshold = useSettingsStore((s) => s.embeddingsMatchThreshold);
  const embeddingsMatchMargin = useSettingsStore((s) => s.embeddingsMatchMargin);
  const autoClassifyEnabled = useSettingsStore((s) => s.autoClassifyEnabled);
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
    settingsLoaded,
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
    embeddingsMatchThreshold,
    embeddingsMatchMargin,
    autoClassifyEnabled,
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
