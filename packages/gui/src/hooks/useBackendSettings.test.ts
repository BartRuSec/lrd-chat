import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useBackendSettings, fetchSettings } from './useBackendSettings';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import type { SettingsSnapshot } from '../types';
import { setEventsChannel, emitDataChanged } from '../test/eventsChannel';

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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is unloaded (no fabricated defaults) until the main process answers, then loads on mount', async () => {
    const mockGet = vi.fn().mockResolvedValue(snapshot({ temperature: 0.9 }));
    setEventsChannel({ getSettings: mockGet });

    const { result } = renderHook(() => useBackendSettings());
    expect(result.current.settings).toBeNull();
    expect(result.current.loaded).toBe(false);

    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.settings?.temperature).toBe(0.9);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('REGRESSION: the model id and its on-disk readiness arrive together, so a downloaded model is active right after load', async () => {
    setEventsChannel({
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
    setEventsChannel({ getSettings: vi.fn().mockRejectedValue(new Error('ipc down')) });

    const { result } = renderHook(() => useBackendSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.settings).toBeNull();
  });

  it('update round-trips through IPC and the data:changed broadcast re-reads the view (not optimistic)', async () => {
    // Mirrors the main process: the write lands on the "disk" copy first,
    // then the post-write `data:changed` broadcast is what makes the view
    // re-read (the write's own response is not the view's source).
    let onDisk = snapshot();
    const mockGet = vi.fn(async () => onDisk);
    const mockUpdate = vi.fn(async (partial: Partial<SettingsSnapshot>) => {
      onDisk = { ...onDisk, ...partial };
      emitDataChanged({ domain: 'settings' });
      return onDisk;
    });
    setEventsChannel({ getSettings: mockGet, updateSettings: mockUpdate });

    const { result } = renderHook(() => useBackendSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.settings?.temperature).toBe(0.7);

    await act(async () => {
      await result.current.update('temperature', 1.2);
    });

    expect(mockUpdate).toHaveBeenCalledWith({ temperature: 1.2 });
    await waitFor(() => expect(result.current.settings?.temperature).toBe(1.2));
  });

  it('update("apiKey") round-trips the key through IPC and surfaces the decrypted key', async () => {
    let onDisk = snapshot();
    const mockGet = vi.fn(async () => onDisk);
    const mockUpdate = vi.fn(async (partial: Partial<SettingsSnapshot>) => {
      onDisk = { ...onDisk, ...partial };
      emitDataChanged({ domain: 'settings' });
      return onDisk;
    });
    setEventsChannel({ getSettings: mockGet, updateSettings: mockUpdate });

    const { result } = renderHook(() => useBackendSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => {
      await result.current.update('apiKey', 'sk-secret');
    });

    expect(mockUpdate).toHaveBeenCalledWith({ apiKey: 'sk-secret' });
    await waitFor(() => expect(result.current.settings?.apiKey).toBe('sk-secret'));
  });

  it('reset round-trips and takes the readiness the main process reports', async () => {
    let onDisk = snapshot();
    const mockGet = vi.fn(async () => onDisk);
    const mockReset = vi.fn(async () => {
      onDisk = snapshot({ localEmbeddingsModelReady: true });
      emitDataChanged({ domain: 'settings' });
      return onDisk;
    });
    setEventsChannel({ getSettings: mockGet, resetSettings: mockReset });

    const { result } = renderHook(() => useBackendSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => {
      await result.current.reset();
    });

    expect(mockReset).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.settings?.localEmbeddingsModelReady).toBe(true));
  });

  it('a data:changed broadcast from main makes the view re-read', async () => {
    const mockGet = vi
      .fn()
      .mockResolvedValueOnce(snapshot({ selectedModel: 'm1' }))
      .mockResolvedValueOnce(snapshot({ selectedModel: 'm2' }));
    setEventsChannel({ getSettings: mockGet });

    const { result } = renderHook(() => useBackendSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.settings?.selectedModel).toBe('m1');

    act(() => {
      emitDataChanged({ domain: 'settings' });
    });
    await waitFor(() => expect(result.current.settings?.selectedModel).toBe('m2'));
  });

  it('ignores data:changed for other domains', async () => {
    const mockGet = vi.fn().mockResolvedValue(snapshot());
    setEventsChannel({ getSettings: mockGet });

    renderHook(() => useBackendSettings());
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));

    act(() => {
      emitDataChanged({ domain: 'sessions' });
      emitDataChanged({ domain: 'mcp', sessionId: 'sess-1' });
    });
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
  });

  it('refresh re-reads from the main process (e.g. after a model download)', async () => {
    const mockGet = vi
      .fn()
      .mockResolvedValueOnce(snapshot({ localEmbeddingsModelReady: false }))
      .mockResolvedValueOnce(snapshot({ localEmbeddingsModelReady: true }));
    setEventsChannel({ getSettings: mockGet });

    const { result } = renderHook(() => useBackendSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.settings?.localEmbeddingsModelReady).toBe(false);

    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.settings?.localEmbeddingsModelReady).toBe(true);
  });

  it('each consumer fetches independently; the imperative helper is plain IPC', async () => {
    const mockGet = vi.fn().mockResolvedValue(snapshot({ selectedModel: 'm1' }));
    setEventsChannel({ getSettings: mockGet });

    const a = renderHook(() => useBackendSettings());
    const b = renderHook(() => useBackendSettings());
    await waitFor(() => expect(a.result.current.loaded).toBe(true));
    await waitFor(() => expect(b.result.current.loaded).toBe(true));

    expect(a.result.current.settings?.selectedModel).toBe('m1');
    expect(b.result.current.settings?.selectedModel).toBe('m1');
    expect((await fetchSettings())?.selectedModel).toBe('m1');
    expect(mockGet).toHaveBeenCalledTimes(3); // one read per consumer + one per the helper
  });
});
