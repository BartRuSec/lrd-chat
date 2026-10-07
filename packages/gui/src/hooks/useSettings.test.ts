import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import { useSettings, isEmbeddingsReady, isAutoClassifyEnabled } from './useSettings';

const mockBackendSettings: { current: Record<string, unknown> | null } = {
  current: {
    apiEndpoint: DEFAULT_API_ENDPOINT,
    apiKey: '',
    systemPrompt: 'You are a helpful assistant.',
    temperature: 0.7,
    maxTokens: 4096,
    selectedModel: '',
    apiType: 'openai',
    localEmbeddingsModelReady: true,
  },
};

const mockUpdate = vi.fn();
const mockReset = vi.fn();
const mockRefresh = vi.fn();

vi.mock('./useBackendSettings', () => ({
  useBackendSettings: () => ({
    settings: mockBackendSettings.current,
    loaded: mockBackendSettings.current !== null,
    update: mockUpdate,
    reset: mockReset,
    refresh: mockRefresh,
  }),
}));

describe('useSettings hook (thin facade over useBackendSettings)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBackendSettings.current = {
      apiEndpoint: DEFAULT_API_ENDPOINT,
      apiKey: '',
      systemPrompt: 'You are a helpful assistant.',
      temperature: 0.7,
      maxTokens: 4096,
      selectedModel: '',
      apiType: 'openai',
      localEmbeddingsModelReady: true,
    };
  });

  it('spreads the snapshot fields (apiEndpoint, apiKey, …)', () => {
    const { result } = renderHook(() => useSettings());
    expect(result.current.apiEndpoint).toBe(DEFAULT_API_ENDPOINT);
    expect(result.current.apiKey).toBe('');
    expect(result.current.systemPrompt).toBe('You are a helpful assistant.');
    expect(result.current.temperature).toBe(0.7);
    expect(result.current.maxTokens).toBe(4096);
    expect(result.current.selectedModel).toBe('');
    expect(result.current.apiType).toBe('openai');
  });

  it('exposes the main-process embeddings readiness and loaded state', () => {
    const { result } = renderHook(() => useSettings());
    expect(result.current.localEmbeddingsModelReady).toBe(true);
    expect(result.current.settingsLoaded).toBe(true);
  });

  it('maps update/reset/refresh to the backend-settings round trip', () => {
    const { result } = renderHook(() => useSettings());
    expect(result.current.updateSetting).toBe(mockUpdate);
    expect(result.current.resetSettings).toBe(mockReset);
    expect(result.current.refreshSettings).toBe(mockRefresh);
  });

  it('no longer exposes connection state (main-process domain now)', () => {
    const { result } = renderHook(() => useSettings());
    expect(result.current).not.toHaveProperty('connectionStatus');
    expect(result.current).not.toHaveProperty('checkBackendConnection');
    expect(result.current).not.toHaveProperty('switchModel');
    expect(result.current).not.toHaveProperty('testConnection');
    expect(result.current).not.toHaveProperty('resetForEndpointSwitch');
  });

  it('falls back to empty placeholders (not defaults) before the main process answers', () => {
    mockBackendSettings.current = null;
    const { result } = renderHook(() => useSettings());
    expect(result.current.settingsLoaded).toBe(false);
    expect(result.current.apiEndpoint).toBe('');
    expect(result.current.localEmbeddingsModelReady).toBe(false);
  });
});

describe('isEmbeddingsReady / isAutoClassifyEnabled', () => {
  it('local provider is ready when the model is downloaded', () => {
    expect(isEmbeddingsReady({ embeddingsProvider: 'local', localEmbeddingsModelReady: true, apiType: 'openai' })).toBe(true);
    expect(isEmbeddingsReady({ embeddingsProvider: 'local', localEmbeddingsModelReady: false, apiType: 'openai' })).toBe(false);
  });

  it('api provider needs an OpenAI-type backend and a configured model', () => {
    expect(isEmbeddingsReady({ embeddingsProvider: 'api', localEmbeddingsModelReady: false, apiType: 'openai', embeddingsModel: 'text-embedding-3-small' })).toBe(true);
    expect(isEmbeddingsReady({ embeddingsProvider: 'api', localEmbeddingsModelReady: false, apiType: 'anthropic', embeddingsModel: 'text-embedding-3-small' })).toBe(false);
    expect(isEmbeddingsReady({ embeddingsProvider: 'api', localEmbeddingsModelReady: false, apiType: 'openai', embeddingsModel: '  ' })).toBe(false);
  });

  it('auto-classify is on by default and needs embeddings readiness', () => {
    expect(isAutoClassifyEnabled({ autoClassifyEnabled: undefined, embeddingsProvider: 'local', localEmbeddingsModelReady: true, apiType: 'openai' })).toBe(true);
    expect(isAutoClassifyEnabled({ autoClassifyEnabled: true, embeddingsProvider: 'local', localEmbeddingsModelReady: false, apiType: 'openai' })).toBe(false);
    expect(isAutoClassifyEnabled({ autoClassifyEnabled: false, embeddingsProvider: 'local', localEmbeddingsModelReady: true, apiType: 'openai' })).toBe(false);
  });
});
