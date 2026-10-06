import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';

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

const mockStoreState = {
  apiEndpoint: DEFAULT_API_ENDPOINT,
  apiKey: '',
  systemPrompt: 'You are a helpful assistant.',
  temperature: 0.7,
  maxTokens: 4096,
  selectedModel: '',
  apiType: 'openai' as const,
  connectionStatus: 'disconnected' as const,
  updateSetting: vi.fn(),
  resetSettings: vi.fn(),
  switchModel: vi.fn(),
  testConnection: vi.fn(),
  resetForEndpointSwitch: vi.fn(),
  checkBackendConnection: vi.fn(),
};

vi.mock('../stores/connectionStore', () => ({
  useConnectionStore: vi.fn((selector: (s: Record<string, unknown>) => unknown) =>
    selector(mockStoreState as unknown as Record<string, unknown>),
  ),
}));

vi.mock('./useBackendSettings', () => ({
  useBackendSettings: () => ({
    settings: mockBackendSettings.current,
    loaded: mockBackendSettings.current !== null,
    update: mockStoreState.updateSetting,
    reset: mockStoreState.resetSettings,
    refresh: vi.fn(),
  }),
}));

import { useSettings } from './useSettings';

describe('useSettings hook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns apiEndpoint from the store', () => {
    const { result } = renderHook(() => useSettings());
    expect(result.current.apiEndpoint).toBe(DEFAULT_API_ENDPOINT);
  });

  it('returns apiKey from the store', () => {
    const { result } = renderHook(() => useSettings());
    expect(result.current.apiKey).toBe('');
  });

  it('returns connectionStatus from the store', () => {
    const { result } = renderHook(() => useSettings());
    expect(result.current.connectionStatus).toBe('disconnected');
  });

  it('returns checkBackendConnection from the store', () => {
    const { result } = renderHook(() => useSettings());
    expect(result.current.checkBackendConnection).toBe(mockStoreState.checkBackendConnection);
    expect(typeof result.current.checkBackendConnection).toBe('function');
  });

  it('exposes the main-process embeddings readiness and loaded state', () => {
    const { result } = renderHook(() => useSettings());
    expect(result.current.localEmbeddingsModelReady).toBe(true);
    expect(result.current.settingsLoaded).toBe(true);
  });

  it('falls back to empty placeholders (not defaults) before the main process answers', () => {
    const saved = mockBackendSettings.current;
    mockBackendSettings.current = null;
    const { result } = renderHook(() => useSettings());
    expect(result.current.settingsLoaded).toBe(false);
    expect(result.current.apiEndpoint).toBe('');
    expect(result.current.localEmbeddingsModelReady).toBe(false);
    mockBackendSettings.current = saved;
  });

  it('returns all expected fields', () => {
    const { result } = renderHook(() => useSettings());
    expect(result.current).toHaveProperty('apiEndpoint');
    expect(result.current).toHaveProperty('apiKey');
    expect(result.current).toHaveProperty('systemPrompt');
    expect(result.current).toHaveProperty('temperature');
    expect(result.current).toHaveProperty('maxTokens');
    expect(result.current).toHaveProperty('selectedModel');
    expect(result.current).toHaveProperty('apiType');
    expect(result.current).toHaveProperty('connectionStatus');
    expect(result.current).toHaveProperty('updateSetting');
    expect(result.current).toHaveProperty('resetSettings');
    expect(result.current).toHaveProperty('switchModel');
    expect(result.current).toHaveProperty('testConnection');
    expect(result.current).toHaveProperty('resetForEndpointSwitch');
    expect(result.current).toHaveProperty('checkBackendConnection');
  });
});
