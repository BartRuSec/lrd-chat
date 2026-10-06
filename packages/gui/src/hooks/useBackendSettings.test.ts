import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import {
  useBackendSettings,
  fetchSettings,
  updateBackendSettings,
  __resetBackendSettingsForTests,
} from './useBackendSettings';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import type { SettingsSnapshot } from '../types';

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

describe('useBackendSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    act(() => __resetBackendSettingsForTests());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is unloaded (no fabricated defaults) until the main process answers, then loads on first use', async () => {
    const mockGet = vi.fn().mockResolvedValue(snapshot({ temperature: 0.9 }));
    vi.stubGlobal('electron', { getSettings: mockGet });

    const { result } = renderHook(() => useBackendSettings());
    expect(result.current.settings).toBeNull();
    expect(result.current.loaded).toBe(false);

    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.settings?.temperature).toBe(0.9);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('REGRESSION: the model id and its on-disk readiness arrive together, so a downloaded model is active right after load', async () => {
    vi.stubGlobal('electron', {
      getSettings: vi.fn().mockResolvedValue(
        snapshot({ localEmbeddingsModelId: 'Xenova/multilingual-e5-small', localEmbeddingsModelReady: true }),
      ),
    });

    const { result } = renderHook(() => useBackendSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));

    expect(result.current.settings?.localEmbeddingsModelId).toBe('Xenova/multilingual-e5-small');
    expect(result.current.settings?.localEmbeddingsModelReady).toBe(true);
  });

  it('marks loaded even when getSettings rejects, leaving settings null', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('electron', { getSettings: vi.fn().mockRejectedValue(new Error('ipc down')) });

    const { result } = renderHook(() => useBackendSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.settings).toBeNull();
  });

  it('update round-trips through IPC and applies the response (not optimistic)', async () => {
    const mockUpdate = vi.fn().mockResolvedValue(snapshot({ temperature: 1.2 }));
    vi.stubGlobal('electron', { getSettings: vi.fn().mockResolvedValue(snapshot()), updateSettings: mockUpdate });

    const { result } = renderHook(() => useBackendSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));

    await act(async () => {
      await result.current.update('temperature', 1.2);
    });

    expect(mockUpdate).toHaveBeenCalledWith({ temperature: 1.2 });
    expect(result.current.settings?.temperature).toBe(1.2);
  });

  it('update is a no-op when window.electron is unavailable', async () => {
    vi.stubGlobal('electron', undefined);
    await expect(updateBackendSettings({ temperature: 1 })).resolves.toBeNull();
  });

  it('update("apiKey") round-trips the key through IPC and surfaces the decrypted key', async () => {
    const mockUpdate = vi.fn().mockResolvedValue(snapshot({ apiKey: 'sk-secret' }));
    vi.stubGlobal('electron', { getSettings: vi.fn().mockResolvedValue(snapshot()), updateSettings: mockUpdate });

    const { result } = renderHook(() => useBackendSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => {
      await result.current.update('apiKey', 'sk-secret');
    });

    expect(mockUpdate).toHaveBeenCalledWith({ apiKey: 'sk-secret' });
    expect(result.current.settings?.apiKey).toBe('sk-secret');
  });

  it('reset round-trips and takes the readiness the main process reports', async () => {
    const mockReset = vi.fn().mockResolvedValue(snapshot({ localEmbeddingsModelReady: true }));
    vi.stubGlobal('electron', { getSettings: vi.fn().mockResolvedValue(snapshot()), resetSettings: mockReset });

    const { result } = renderHook(() => useBackendSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => {
      await result.current.reset();
    });

    expect(mockReset).toHaveBeenCalledTimes(1);
    expect(result.current.settings?.localEmbeddingsModelReady).toBe(true);
  });

  it('refresh re-reads from the main process (e.g. after a model download)', async () => {
    const mockGet = vi
      .fn()
      .mockResolvedValueOnce(snapshot({ localEmbeddingsModelReady: false }))
      .mockResolvedValueOnce(snapshot({ localEmbeddingsModelReady: true }));
    vi.stubGlobal('electron', { getSettings: mockGet });

    const { result } = renderHook(() => useBackendSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.settings?.localEmbeddingsModelReady).toBe(false);

    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.settings?.localEmbeddingsModelReady).toBe(true);
  });

  it('shares one copy across consumers and across the imperative helpers', async () => {
    vi.stubGlobal('electron', { getSettings: vi.fn().mockResolvedValue(snapshot({ selectedModel: 'm1' })) });

    const a = renderHook(() => useBackendSettings());
    const b = renderHook(() => useBackendSettings());
    await waitFor(() => expect(a.result.current.loaded).toBe(true));

    expect(b.result.current.settings?.selectedModel).toBe('m1');
    expect((await fetchSettings())?.selectedModel).toBe('m1');
  });
});
