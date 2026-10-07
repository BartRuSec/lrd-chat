import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { act } from '@testing-library/react';
import { useConnectionStore } from './connectionStore';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import type { Model, SettingsSnapshot } from '../types';
import { setEventsChannel } from '../test/eventsChannel';

const snapshot = (overrides: Partial<SettingsSnapshot> = {}): SettingsSnapshot => ({
  apiEndpoint: DEFAULT_API_ENDPOINT,
  systemPrompt: '',
  temperature: 0.7,
  maxTokens: 4096,
  selectedModel: '',
  apiType: 'openai',
  localEmbeddingsModelReady: false,
  ...overrides,
});

const resetStore = () => {
  act(() => {
    useConnectionStore.setState({ models: [], connectionStatus: 'disconnected' });
  });
};

describe('connectionStore — switchModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('persists through IPC — a bare local set is not enough', async () => {
    const mockUpdate = vi.fn().mockResolvedValue(snapshot({ selectedModel: 'llama-3' }));
    setEventsChannel({ updateSettings: mockUpdate });

    await act(async () => {
      await useConnectionStore.getState().switchModel('llama-3');
    });

    expect(mockUpdate).toHaveBeenCalledWith({ selectedModel: 'llama-3' });
  });
});

describe('connectionStore — resetForEndpointSwitch', () => {
  // Hoisted spies shared between the mocked session/chat stores and the test.
  // resetForEndpointSwitch aborts generation through chatStore.abortSession,
  // which delegates to the channel's abortStream; we surface that here.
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

  const mockUpdateSettings = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateSettings.mockResolvedValue(snapshot());
    setEventsChannel({ updateSettings: mockUpdateSettings });
    resetStore();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('aborts the active session stream and clears the selected model in the main process', async () => {
    shared.activeSessionId = 'sess-1';

    await act(async () => {
      await useConnectionStore.getState().resetForEndpointSwitch();
    });

    expect(shared.abortStream).toHaveBeenCalledWith('sess-1');
    // The conversation stays visible across a type/endpoint switch.
    expect(shared.clearChat).not.toHaveBeenCalled();
    // `selectedModel: ''` must reach the main process — it is a persisted
    // setting, not transient UI state.
    expect(mockUpdateSettings).toHaveBeenCalledWith({ selectedModel: '' });
  });

  it('does not abort when there is no active session', async () => {
    shared.activeSessionId = null;

    await act(async () => {
      await useConnectionStore.getState().resetForEndpointSwitch();
    });

    expect(shared.abortStream).not.toHaveBeenCalled();
  });

  it('sets connectionStatus to disconnected and drops the previous backend models', async () => {
    shared.activeSessionId = null;
    act(() => {
      useConnectionStore.setState({ connectionStatus: 'connected', models: [{ id: 'x', name: 'x', ownedBy: '' }] });
    });

    await act(async () => {
      await useConnectionStore.getState().resetForEndpointSwitch();
    });

    const state = useConnectionStore.getState();
    expect(state.connectionStatus).toBe('disconnected');
    expect(state.models).toEqual([]);
  });
});

describe('connectionStore — checkBackendConnection', () => {
  const mockModels: Model[] = [
    { id: 'm1', name: 'gpt-4', ownedBy: 'openai' },
    { id: 'm2', name: 'claude-3', ownedBy: 'anthropic' },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('connectionStatus defaults to disconnected on a fresh store', () => {
    expect(useConnectionStore.getState().connectionStatus).toBe('disconnected');
  });

  it('sets connected when getAvailableModels resolves with models (zero-arg probe)', async () => {
    const mockGetModels = vi.fn().mockResolvedValue(mockModels);
    setEventsChannel({
      getSettings: vi.fn().mockResolvedValue(snapshot({ selectedModel: 'm1' })),
      getAvailableModels: mockGetModels,
    });

    await act(async () => {
      await useConnectionStore.getState().checkBackendConnection();
    });

    const state = useConnectionStore.getState();
    expect(state.connectionStatus).toBe('connected');
    expect(state.models).toEqual(mockModels);
    // Zero-arg — the main process reads its own apiEndpoint/apiKey/apiType.
    expect(mockGetModels).toHaveBeenCalledWith();
  });

  it('auto-selects the first model when none is selected — and persists it to the main process', async () => {
    const mockUpdate = vi.fn().mockResolvedValue(snapshot({ selectedModel: mockModels[0].id }));
    setEventsChannel({
      getSettings: vi.fn().mockResolvedValue(snapshot({ selectedModel: '' })),
      getAvailableModels: vi.fn().mockResolvedValue(mockModels),
      updateSettings: mockUpdate,
    });

    await act(async () => {
      await useConnectionStore.getState().checkBackendConnection();
    });

    expect(mockUpdate).toHaveBeenCalledWith({ selectedModel: mockModels[0].id });
  });

  it('does not overwrite an already-selected model', async () => {
    const mockUpdate = vi.fn();
    setEventsChannel({
      getSettings: vi.fn().mockResolvedValue(snapshot({ selectedModel: 'm2' })),
      getAvailableModels: vi.fn().mockResolvedValue(mockModels),
      updateSettings: mockUpdate,
    });

    await act(async () => {
      await useConnectionStore.getState().checkBackendConnection();
    });

    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('sets disconnected when getAvailableModels rejects', async () => {
    setEventsChannel({
      getSettings: vi.fn().mockResolvedValue(snapshot()),
      getAvailableModels: vi.fn().mockRejectedValue(new Error('Connection refused')),
    });

    await act(async () => {
      await useConnectionStore.getState().checkBackendConnection();
    });

    const state = useConnectionStore.getState();
    expect(state.connectionStatus).toBe('disconnected');
    expect(state.models).toEqual([]);
  });

  it('sets disconnected when the backend call fails (no models API)', async () => {
    // The empty channel is the point of this test; the expected settings
    // failure is logged, not asserted on.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    setEventsChannel({});

    await act(async () => {
      await useConnectionStore.getState().checkBackendConnection();
    });

    expect(useConnectionStore.getState().connectionStatus).toBe('disconnected');
    consoleError.mockRestore();
  });

  it('sets disconnected when the stored apiEndpoint fails isValidUrlFormat (no probe)', async () => {
    const mockGetModels = vi.fn();
    setEventsChannel({
      getSettings: vi.fn().mockResolvedValue(snapshot({ apiEndpoint: 'not-a-url' })),
      getAvailableModels: mockGetModels,
    });

    await act(async () => {
      await useConnectionStore.getState().checkBackendConnection();
    });

    expect(useConnectionStore.getState().connectionStatus).toBe('disconnected');
    expect(mockGetModels).not.toHaveBeenCalled();
  });

  it('endpoint switch mid-flight: a response resolving after resetForEndpointSwitch is discarded', async () => {
    let resolvePromise!: (models: Model[]) => void;
    setEventsChannel({
      getSettings: vi.fn().mockResolvedValue(snapshot()),
      getAvailableModels: vi.fn().mockReturnValue(
        new Promise<Model[]>((resolve) => {
          resolvePromise = resolve;
        }),
      ),
      updateSettings: vi.fn().mockResolvedValue(snapshot()),
    });

    const checkPromise = act(async () => {
      await useConnectionStore.getState().checkBackendConnection();
    });
    // Let the check reach the pending probe before the switch.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      await useConnectionStore.getState().resetForEndpointSwitch();
    });
    act(() => {
      resolvePromise(mockModels);
    });
    await checkPromise;

    expect(useConnectionStore.getState().connectionStatus).toBe('disconnected');
    expect(useConnectionStore.getState().models).toEqual([]);
  });

  it('sequence guard: an earlier overlapping call cannot clobber a later one that resolves first', async () => {
    // Two calls issued back-to-back with IDENTICAL settings (e.g. a mount
    // effect and a manual refresh both firing).
    let resolveFirst!: (models: Model[]) => void;
    let resolveSecond!: (models: Model[]) => void;
    const firstModels: Model[] = [{ id: 'stale', name: 'stale', ownedBy: '' }];
    const secondModels: Model[] = [{ id: 'fresh', name: 'fresh', ownedBy: '' }];

    const mockGetModels = vi
      .fn()
      .mockReturnValueOnce(new Promise<Model[]>((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise<Model[]>((resolve) => { resolveSecond = resolve; }));
    setEventsChannel({
      getSettings: vi.fn().mockResolvedValue(snapshot({ selectedModel: 'x' })),
      getAvailableModels: mockGetModels,
      updateSettings: vi.fn().mockResolvedValue(snapshot()),
    });

    const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const firstCall = act(async () => {
      await useConnectionStore.getState().checkBackendConnection();
    });
    await tick(); // first probe is in flight
    const secondCall = act(async () => {
      await useConnectionStore.getState().checkBackendConnection();
    });
    await tick(); // second probe is in flight

    // The SECOND (newer) call resolves first, then the FIRST (older, stale) one.
    act(() => {
      resolveSecond(secondModels);
    });
    act(() => {
      resolveFirst(firstModels);
    });

    await Promise.all([firstCall, secondCall]);

    expect(useConnectionStore.getState().models).toEqual(secondModels);
  });
});
