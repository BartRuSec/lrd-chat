import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSettingsStore } from './settingsStore';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import type { Model, Settings } from '../types';

const fullSettings = (overrides: Partial<Settings> = {}): Settings => ({
  apiEndpoint: DEFAULT_API_ENDPOINT,
  systemPrompt: '',
  temperature: 0.7,
  maxTokens: 4096,
  selectedModel: '',
  apiType: 'openai',
  ...overrides,
});

/** Reset the mirror store to its initial placeholder state between tests. */
const resetStore = () => {
  act(() => {
    useSettingsStore.setState({
      apiEndpoint: '',
      systemPrompt: '',
      temperature: 0,
      maxTokens: 0,
      selectedModel: '',
      apiType: 'openai',
      apiKey: undefined,
      models: [],
      connectionStatus: 'disconnected',
      settingsLoaded: false,
      localEmbeddingsModelReady: false,
    });
  });
};

describe('Settings Store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetStore();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('starts as an empty placeholder (defaults live in the main process)', () => {
    const { result } = renderHook(() => useSettingsStore());
    expect(result.current.apiEndpoint).toBe('');
    expect(result.current.temperature).toBe(0);
    expect(result.current.settingsLoaded).toBe(false);
  });

  it('loadSettings pulls the full settings via IPC and flips settingsLoaded', async () => {
    const mockGetSettings = vi.fn().mockResolvedValue(fullSettings({ temperature: 0.9 }));
    vi.stubGlobal('electron', { getSettings: mockGetSettings });

    await act(async () => {
      await useSettingsStore.getState().loadSettings();
    });

    expect(mockGetSettings).toHaveBeenCalledTimes(1);
    const state = useSettingsStore.getState();
    expect(state.temperature).toBe(0.9);
    expect(state.apiEndpoint).toBe(DEFAULT_API_ENDPOINT);
    expect(state.settingsLoaded).toBe(true);
  });

  it('loadSettings marks settingsLoaded even when getSettings rejects', async () => {
    vi.stubGlobal('electron', { getSettings: vi.fn().mockRejectedValue(new Error('ipc down')) });

    await act(async () => {
      await useSettingsStore.getState().loadSettings();
    });

    expect(useSettingsStore.getState().settingsLoaded).toBe(true);
    expect(useSettingsStore.getState().apiEndpoint).toBe(''); // placeholders untouched
  });

  it('updateSetting round-trips through IPC and applies the response (not optimistic)', async () => {
    const mockUpdate = vi.fn().mockResolvedValue(fullSettings({ temperature: 0.9 }));
    vi.stubGlobal('electron', { updateSettings: mockUpdate });

    await act(async () => {
      await useSettingsStore.getState().updateSetting('temperature', 0.9);
    });

    expect(mockUpdate).toHaveBeenCalledWith({ temperature: 0.9 });
    expect(useSettingsStore.getState().temperature).toBe(0.9);
  });

  it('updateSetting is a no-op when window.electron is unavailable', async () => {
    await act(async () => {
      await useSettingsStore.getState().updateSetting('temperature', 0.9);
    });
    expect(useSettingsStore.getState().temperature).toBe(0);
  });

  it('updateSetting("apiEndpoint") round-trips the new endpoint', async () => {
    const mockUpdate = vi.fn().mockResolvedValue(fullSettings({ apiEndpoint: 'http://localhost:1234/v1' }));
    vi.stubGlobal('electron', { updateSettings: mockUpdate });

    await act(async () => {
      await useSettingsStore.getState().updateSetting('apiEndpoint', 'http://localhost:1234/v1');
    });

    expect(useSettingsStore.getState().apiEndpoint).toBe('http://localhost:1234/v1');
  });

  it('switchModel persists through IPC — a bare local set is not enough', async () => {
    act(() => {
      useSettingsStore.setState({ selectedModel: 'old-model' });
    });
    const mockUpdate = vi.fn().mockResolvedValue(fullSettings({ selectedModel: 'new-model' }));
    vi.stubGlobal('electron', { updateSettings: mockUpdate });

    await act(async () => {
      await useSettingsStore.getState().switchModel('new-model');
    });

    expect(mockUpdate).toHaveBeenCalledWith({ selectedModel: 'new-model' });
    expect(useSettingsStore.getState().selectedModel).toBe('new-model');
  });

  it('resetSettings round-trips and clears live model-readiness state', async () => {
    act(() => {
      useSettingsStore.setState({ temperature: 0.1, localEmbeddingsModelReady: true });
    });
    const mockReset = vi.fn().mockResolvedValue(fullSettings());
    vi.stubGlobal('electron', { resetSettings: mockReset });

    await act(async () => {
      await useSettingsStore.getState().resetSettings();
    });

    expect(mockReset).toHaveBeenCalledTimes(1);
    const state = useSettingsStore.getState();
    expect(state.temperature).toBe(0.7);
    expect(state.localEmbeddingsModelReady).toBe(false);
  });

  it('has apiType defaulting to openai in the placeholder state', () => {
    expect(useSettingsStore.getState().apiType).toBe('openai');
  });
});

describe('Settings Store — API key (main-process safeStorage)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStore();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('updateSetting("apiKey") round-trips the key through IPC', async () => {
    const mockUpdate = vi.fn().mockResolvedValue(fullSettings({ apiKey: 'sk-test' }));
    vi.stubGlobal('electron', { updateSettings: mockUpdate });

    await act(async () => {
      await useSettingsStore.getState().updateSetting('apiKey', 'sk-test');
    });

    expect(mockUpdate).toHaveBeenCalledWith({ apiKey: 'sk-test' });
    expect(useSettingsStore.getState().apiKey).toBe('sk-test');
  });

  it('loadSettings surfaces the decrypted key from getSettings', async () => {
    vi.stubGlobal('electron', { getSettings: vi.fn().mockResolvedValue(fullSettings({ apiKey: 'sk-restored' })) });

    await act(async () => {
      await useSettingsStore.getState().loadSettings();
    });

    expect(useSettingsStore.getState().apiKey).toBe('sk-restored');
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

  const mockUpdateSettings = vi.fn().mockResolvedValue({ selectedModel: '' });

  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateSettings.mockResolvedValue({ selectedModel: '' });
    vi.stubGlobal('electron', { updateSettings: mockUpdateSettings });
    resetStore();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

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
    // The conversation stays visible across a type/endpoint switch.
    expect(shared.clearChat).not.toHaveBeenCalled();

    // `selectedModel: ''` must reach the main process — it is a persisted
    // setting, not transient UI state.
    expect(mockUpdateSettings).toHaveBeenCalledWith({ selectedModel: '' });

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
        connectionStatus: 'connected',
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
    resetStore();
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

  it('sets connected when getAvailableModels resolves with models (zero-arg probe)', async () => {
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
    // Zero-arg — the main process reads its own apiEndpoint/apiKey/apiType.
    expect(mockGetModels).toHaveBeenCalledWith();
  });

  it('auto-selects the first model when none is selected — and persists it to the main process', async () => {
    const mockGetModels = vi.fn().mockResolvedValue(mockModels);
    const mockUpdate = vi.fn().mockImplementation(async (patch) => patch);
    vi.stubGlobal('electron', { getAvailableModels: mockGetModels, updateSettings: mockUpdate });

    act(() => {
      useSettingsStore.setState({ selectedModel: '' });
    });

    await act(async () => {
      await useSettingsStore.getState().checkBackendConnection();
    });

    expect(mockUpdate).toHaveBeenCalledWith({ selectedModel: mockModels[0].id });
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
    vi.stubGlobal('electron', {
      getAvailableModels: mockGetModels,
      updateSettings: vi.fn().mockImplementation(async (patch) => patch),
    });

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

describe('Settings Store — refreshLocalEmbeddingsReadiness', () => {
  beforeEach(() => {
    resetStore();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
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
