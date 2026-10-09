import { DEFAULT_API_ENDPOINT } from '@lrd-chat/shared/constants';
import type { SettingsSnapshot } from '../types';

/**
 * A `SettingsSnapshot` as the main process would send it. `embeddingsReady`
 * and `autoClassifyActive` are derived the way `toSnapshot` derives them
 * (`electron/src/settings/settings.ts`), unless a test overrides them
 * explicitly — so a test that flips `localEmbeddingsModelReady` or
 * `autoClassifyEnabled` still sees the matching derived readiness.
 */
export const settingsSnapshot = (overrides: Partial<SettingsSnapshot> = {}): SettingsSnapshot => {
  const base = {
    apiEndpoint: DEFAULT_API_ENDPOINT,
    systemPrompt: '',
    temperature: 0.7,
    maxTokens: 4096,
    selectedModel: '',
    apiType: 'openai' as const,
    localEmbeddingsModelReady: false,
    ...overrides,
  };
  const embeddingsReady =
    overrides.embeddingsReady ??
    (base.embeddingsProvider === 'api'
      ? base.apiType === 'openai' && Boolean(base.embeddingsModel?.trim())
      : base.localEmbeddingsModelReady);
  const autoClassifyActive = overrides.autoClassifyActive ?? (base.autoClassifyEnabled !== false && embeddingsReady);
  return { ...base, embeddingsReady, autoClassifyActive };
};
