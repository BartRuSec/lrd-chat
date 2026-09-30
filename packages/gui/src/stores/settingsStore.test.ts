import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSettingsStore } from './settingsStore';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import type { Model } from '../types';

describe('Settings Store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should have default settings', () => {
    const { result } = renderHook(() => useSettingsStore());
    const state = result.current;

    expect(state.apiEndpoint).toBe(DEFAULT_API_ENDPOINT);
    expect(state.temperature).toBe(0.7);
    expect(state.maxTokens).toBe(4096);
  });

  it('should update a setting', () => {
    const { result } = renderHook(() => useSettingsStore());

    act(() => {
      result.current.updateSetting('temperature', 0.9);
    });

    expect(result.current.temperature).toBe(0.9);
  });

  it('should update API endpoint', () => {
    const { result } = renderHook(() => useSettingsStore());

    act(() => {
      result.current.updateSetting('apiEndpoint', 'http://localhost:1234/v1');
    });

    expect(result.current.apiEndpoint).toBe('http://localhost:1234/v1');
  });

  it('should have switchModel function', () => {
    const { result } = renderHook(() => useSettingsStore());
    expect(typeof result.current.switchModel).toBe('function');
  });

  it('should have apiType default to openai', () => {
    const { result } = renderHook(() => useSettingsStore());
    expect(result.current.apiType).toBe('openai');
  });

  it('should have reasoningControlEnabled default to false', () => {
    const { result } = renderHook(() => useSettingsStore());
    expect(result.current.reasoningControlEnabled).toBe(false);
  });

  it('should update reasoningControlEnabled', () => {
    const { result } = renderHook(() => useSettingsStore());

    act(() => {
      result.current.updateSetting('reasoningControlEnabled', true);
    });

    expect(result.current.reasoningControlEnabled).toBe(true);
  });

  it('switchModel sets selectedModel without any IPC load/unload', () => {
    const mockLoadModel = vi.fn();
    vi.stubGlobal('electron', { loadModel: mockLoadModel });
    act(() => {
      useSettingsStore.setState({ selectedModel: 'old-model' });
    });

    act(() => {
      useSettingsStore.getState().switchModel('new-model');
    });

    expect(useSettingsStore.getState().selectedModel).toBe('new-model');
    expect(mockLoadModel).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });
});

describe('Settings Store — resetForEndpointSwitch', () => {
  // Hoisted spies shared between the mocked session/chat stores and the test.
  // resetForEndpointSwitch aborts generation through chatStore.abortSession,
  // which delegates to electron.abortStream; we surface that here.
  const shared = vi.hoisted<{
    abortStream: Mock;
    clearChat: Mock;
    activeSessionId: string | null;
  }>(() => ({
    abortStream: vi.fn(),
    clearChat: vi.fn(),
    activeSessionId: 'sess-1',
  }));

  vi.mock('./sessionStore', () => ({
    useSessionStore: { getState: () => ({ activeSessionId: shared.activeSessionId }) },
  }));

  vi.mock('./chatStore', () => ({
    useChatStore: {
      getState: () => ({
        abortSession: (id: string) => {
          shared.abortStream(id);
        },
        clearChat: shared.clearChat,
      }),
    },
  }));

  it('aborts the active session stream and resets model/chat state', async () => {
    shared.activeSessionId = 'sess-1';
    shared.abortStream.mockClear();
    shared.clearChat.mockClear();
    // Start from a populated model so the reset has something to clear.
    act(() => {
      useSettingsStore.setState({ selectedModel: 'gpt-4o' });
    });

    await act(async () => {
      await useSettingsStore.getState().resetForEndpointSwitch();
    });

    // Aborts the in-flight generation for the active session.
    expect(shared.abortStream).toHaveBeenCalledWith('sess-1');
    expect(shared.clearChat).toHaveBeenCalledTimes(1);

    // Drops the previous backend's model.
    const state = useSettingsStore.getState();
    expect(state.selectedModel).toBe('');
  });

  it('does not abort when there is no active session', async () => {
    shared.activeSessionId = null;
    shared.abortStream.mockClear();
    shared.clearChat.mockClear();
    act(() => {
      useSettingsStore.setState({ selectedModel: 'gpt-4o' });
    });

    await act(async () => {
      await useSettingsStore.getState().resetForEndpointSwitch();
    });

    expect(shared.abortStream).not.toHaveBeenCalled();

    const state = useSettingsStore.getState();
    expect(state.selectedModel).toBe('');
  });

  it('resetForEndpointSwitch sets connectionStatus to disconnected', async () => {
    shared.activeSessionId = null;
    act(() => {
      useSettingsStore.setState({
        selectedModel: 'gpt-4o',
        connectionStatus: 'connected' as const,
      });
    });

    await act(async () => {
      await useSettingsStore.getState().resetForEndpointSwitch();
    });

    const state = useSettingsStore.getState();
    expect(state.connectionStatus).toBe('disconnected');
  });
});

describe('Settings Store — checkBackendConnection', () => {
  const mockModels: Model[] = [
    { id: 'm1', name: 'gpt-4', ownedBy: 'openai' },
    { id: 'm2', name: 'claude-3', ownedBy: 'anthropic' },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    act(() => {
      useSettingsStore.setState({
        apiEndpoint: DEFAULT_API_ENDPOINT,
        apiKey: '',
        selectedModel: '',
        connectionStatus: 'disconnected',
        models: [],
      });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('connectionStatus defaults to disconnected on fresh store', () => {
    const state = useSettingsStore.getState();
    expect(state.connectionStatus).toBe('disconnected');
  });

  it('sets connected when getAvailableModels resolves with models', async () => {
    const mockGetModels = vi.fn().mockResolvedValue(mockModels);
    vi.stubGlobal('electron', { getAvailableModels: mockGetModels });

    act(() => {
      useSettingsStore.setState({ selectedModel: 'm1' });
    });

    await act(async () => {
      await useSettingsStore.getState().checkBackendConnection();
    });

    const state = useSettingsStore.getState();
    expect(state.connectionStatus).toBe('connected');
    expect(state.models).toEqual(mockModels);
    // apiType is threaded through (defaults to 'openai')
    expect(mockGetModels).toHaveBeenCalledWith(DEFAULT_API_ENDPOINT, '', 'openai');
  });

  it('auto-selects the first model when none is selected', async () => {
    const mockGetModels = vi.fn().mockResolvedValue(mockModels);
    vi.stubGlobal('electron', { getAvailableModels: mockGetModels });

    act(() => {
      useSettingsStore.setState({ selectedModel: '' });
    });

    await act(async () => {
      await useSettingsStore.getState().checkBackendConnection();
    });

    expect(useSettingsStore.getState().selectedModel).toBe(mockModels[0].id);
  });

  it('does not overwrite an already-selected model', async () => {
    const mockGetModels = vi.fn().mockResolvedValue(mockModels);
    vi.stubGlobal('electron', { getAvailableModels: mockGetModels });

    act(() => {
      useSettingsStore.setState({ selectedModel: 'm2' });
    });

    await act(async () => {
      await useSettingsStore.getState().checkBackendConnection();
    });

    expect(useSettingsStore.getState().selectedModel).toBe('m2');
  });

  it('sets disconnected when getAvailableModels rejects', async () => {
    const mockGetModels = vi.fn().mockRejectedValue(new Error('Connection refused'));
    vi.stubGlobal('electron', { getAvailableModels: mockGetModels });

    await act(async () => {
      await useSettingsStore.getState().checkBackendConnection();
    });

    const state = useSettingsStore.getState();
    expect(state.connectionStatus).toBe('disconnected');
    expect(state.models).toEqual([]);
  });

  it('sets disconnected when window.electron is undefined', async () => {
    vi.stubGlobal('electron', undefined);

    await act(async () => {
      await useSettingsStore.getState().checkBackendConnection();
    });

    expect(useSettingsStore.getState().connectionStatus).toBe('disconnected');
  });

  it('sets disconnected when apiEndpoint fails isValidUrlFormat (no IPC call)', async () => {
    const mockGetModels = vi.fn();
    vi.stubGlobal('electron', { getAvailableModels: mockGetModels });

    act(() => {
      useSettingsStore.setState({ apiEndpoint: 'not-a-url' });
    });

    await act(async () => {
      await useSettingsStore.getState().checkBackendConnection();
    });

    expect(useSettingsStore.getState().connectionStatus).toBe('disconnected');
    expect(mockGetModels).not.toHaveBeenCalled();
  });

  it('stale guard: discards a response that resolves after apiEndpoint changed', async () => {
    // Simulate a slow response that resolves after the endpoint changed.
    let resolvePromise!: (models: Model[]) => void;
    const mockGetModels = vi.fn().mockReturnValue(
      new Promise<Model[]>((resolve) => {
        resolvePromise = resolve;
      }),
    );
    vi.stubGlobal('electron', { getAvailableModels: mockGetModels });

    const checkPromise = act(async () => {
      await useSettingsStore.getState().checkBackendConnection();
    });

    // While the first check is in flight, change the endpoint (simulating a
    // newer check that would overwrite the stale one).
    act(() => {
      useSettingsStore.setState({ apiEndpoint: 'http://new-endpoint:8000/v1' });
    });

    // Now resolve the stale response — it should be discarded.
    act(() => {
      resolvePromise(mockModels);
    });

    await checkPromise;

    // The connectionStatus should NOT be 'connected' because the endpoint changed.
    // (The stale guard in the success path returns early without setting state.)
    const state = useSettingsStore.getState();
    expect(state.connectionStatus).not.toBe('connected');
  });

  it('sequence guard: an earlier overlapping call cannot clobber a later one that resolves first, even with unchanged endpoint/apiKey/apiType', async () => {
    // Two calls issued back-to-back with IDENTICAL params (e.g. a mount
    // effect and a manual refresh both firing) — the endpoint-changed guard
    // alone can't catch this since nothing about the connection changed.
    let resolveFirst!: (models: Model[]) => void;
    let resolveSecond!: (models: Model[]) => void;
    const firstModels: Model[] = [{ id: 'stale', name: 'stale', ownedBy: '' }];
    const secondModels: Model[] = [{ id: 'fresh', name: 'fresh', ownedBy: '' }];

    const mockGetModels = vi
      .fn()
      .mockReturnValueOnce(new Promise<Model[]>((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise<Model[]>((resolve) => { resolveSecond = resolve; }));
    vi.stubGlobal('electron', { getAvailableModels: mockGetModels });

    const firstCall = act(async () => {
      await useSettingsStore.getState().checkBackendConnection();
    });
    const secondCall = act(async () => {
      await useSettingsStore.getState().checkBackendConnection();
    });

    // The SECOND (newer) call resolves first...
    act(() => {
      resolveSecond(secondModels);
    });
    // ...then the FIRST (older, now-stale) call resolves after it.
    act(() => {
      resolveFirst(firstModels);
    });

    await Promise.all([firstCall, secondCall]);

    // The later-issued call's result must win — the earlier one must not
    // clobber it just because it happened to resolve last.
    expect(useSettingsStore.getState().models).toEqual(secondModels);
  });

});

describe('Settings Store — partialize', () => {
  it('persist partialize excludes transient fields and keeps only real settings', () => {
    // Trigger a state change so zustand/persist writes to localStorage.
    // The partialize config ensures only the real settings are persisted.
    useSettingsStore.getState().updateSetting('temperature', 0.5);

    // Read the persisted blob from localStorage
    const raw = localStorage.getItem('lrd-chat-settings');
    expect(raw).toBeTruthy();
    if (!raw) return;

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    // zustand/persist wraps the state in a `state` key
    const persisted = (parsed.state ?? parsed) as Record<string, unknown>;

    // Real settings present
    expect(persisted).toHaveProperty('apiEndpoint');
    expect(persisted).toHaveProperty('systemPrompt');
    expect(persisted).toHaveProperty('temperature');
    expect(persisted).toHaveProperty('maxTokens');
    expect(persisted).toHaveProperty('selectedModel');
    expect(persisted).toHaveProperty('apiType');
    expect(persisted).toHaveProperty('reasoningControlEnabled');
    expect(persisted).toHaveProperty('embeddingsProvider');
    expect(persisted).toHaveProperty('localEmbeddingsModelId');
    expect(persisted).toHaveProperty('embeddingsModel');

    // apiKey is NOT persisted — it is encrypted in the OS keychain (safeStorage)
    expect(persisted).not.toHaveProperty('apiKey');

    // Transient fields excluded
    expect(persisted).not.toHaveProperty('connectionStatus');
    expect(persisted).not.toHaveProperty('models');
    // Live on-disk-download state — deliberately not a persisted preference.
    expect(persisted).not.toHaveProperty('localEmbeddingsModelReady');
  });
});

describe('Settings Store — refreshLocalEmbeddingsReadiness', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    act(() => {
      useSettingsStore.setState({ localEmbeddingsModelReady: false });
    });
  });

  it('sets localEmbeddingsModelReady from embed:isModelReady for the currently-selected model', async () => {
    const mockIsReady = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('electron', { isLocalEmbeddingModelReady: mockIsReady });
    act(() => {
      useSettingsStore.setState({ localEmbeddingsModelId: 'Xenova/multilingual-e5-small' });
    });

    await act(async () => {
      await useSettingsStore.getState().refreshLocalEmbeddingsReadiness();
    });

    expect(mockIsReady).toHaveBeenCalledWith('Xenova/multilingual-e5-small');
    expect(useSettingsStore.getState().localEmbeddingsModelReady).toBe(true);
  });

  it('sets false when window.electron is undefined', async () => {
    vi.stubGlobal('electron', undefined);

    await act(async () => {
      await useSettingsStore.getState().refreshLocalEmbeddingsReadiness();
    });

    expect(useSettingsStore.getState().localEmbeddingsModelReady).toBe(false);
  });

  it('sets false when the IPC call rejects', async () => {
    vi.stubGlobal('electron', { isLocalEmbeddingModelReady: vi.fn().mockRejectedValue(new Error('boom')) });
    act(() => {
      useSettingsStore.setState({ localEmbeddingsModelId: 'Xenova/multilingual-e5-small', localEmbeddingsModelReady: true });
    });

    await act(async () => {
      await useSettingsStore.getState().refreshLocalEmbeddingsReadiness();
    });

    expect(useSettingsStore.getState().localEmbeddingsModelReady).toBe(false);
  });
});

describe('Settings Store — API key at rest (safeStorage)', () => {
  beforeEach(() => {
    act(() => {
      useSettingsStore.setState({ apiKey: undefined, apiKeyLoaded: false });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('updateSetting("apiKey") pushes the key to the encrypted store', () => {
    const mockSaveApiKey = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('electron', { saveApiKey: mockSaveApiKey });

    useSettingsStore.getState().updateSetting('apiKey', 'sk-test');

    expect(useSettingsStore.getState().apiKey).toBe('sk-test');
    expect(mockSaveApiKey).toHaveBeenCalledWith('sk-test');
  });

  it('loadStoredApiKey restores a stored key into memory', async () => {
    const mockLoadApiKey = vi.fn().mockResolvedValue('sk-restored');
    vi.stubGlobal('electron', { loadApiKey: mockLoadApiKey });

    await useSettingsStore.getState().loadStoredApiKey();

    expect(mockLoadApiKey).toHaveBeenCalled();
    expect(useSettingsStore.getState().apiKey).toBe('sk-restored');
    expect(useSettingsStore.getState().apiKeyLoaded).toBe(true);
  });

  it('loadStoredApiKey does not overwrite a key already in memory', async () => {
    const mockLoadApiKey = vi.fn().mockResolvedValue('sk-stale');
    vi.stubGlobal('electron', { loadApiKey: mockLoadApiKey });
    useSettingsStore.setState({ apiKey: 'sk-typed' });

    await useSettingsStore.getState().loadStoredApiKey();

    expect(useSettingsStore.getState().apiKey).toBe('sk-typed');
    expect(useSettingsStore.getState().apiKeyLoaded).toBe(true);
  });

  it('loadStoredApiKey marks itself loaded even when no key was ever stored', async () => {
    const mockLoadApiKey = vi.fn().mockResolvedValue(null);
    vi.stubGlobal('electron', { loadApiKey: mockLoadApiKey });

    await useSettingsStore.getState().loadStoredApiKey();

    expect(useSettingsStore.getState().apiKey).toBeUndefined();
    expect(useSettingsStore.getState().apiKeyLoaded).toBe(true);
  });
});
