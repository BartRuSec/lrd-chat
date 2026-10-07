import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useConnection } from './useConnection';
import { setEventsChannel, emitDataChanged } from '../test/eventsChannel';
import type { Model, ConnectionState } from '../types';

const mockGetConnectionState = vi.fn();

const models: Model[] = [
  { id: 'm1', name: 'gpt-4', ownedBy: 'openai' },
  { id: 'm2', name: 'claude-3', ownedBy: 'anthropic' },
];

const connectedState: ConnectionState = { status: 'connected', models };
const disconnectedState: ConnectionState = { status: 'disconnected', models: [] };

const flushPromises = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Simulates the main process's `data:changed` broadcast for the models
 * domain: mounted hooks re-read `ai:connectionState`, which answers with
 * `next` from the next call on.
 */
const emitModels = async (next: ConnectionState): Promise<void> => {
  mockGetConnectionState.mockResolvedValue(next);
  await act(async () => {
    emitDataChanged({ domain: 'models' });
    await flushPromises();
  });
};

describe('useConnection (connection-state hook)', () => {
  /** Renders the hook with a seeded connection state and waits for the mount read to land. */
  const renderConnection = async (state: ConnectionState) => {
    mockGetConnectionState.mockResolvedValue(state);
    const rendered = renderHook(() => useConnection());
    await act(async () => {
      await flushPromises();
    });
    return rendered;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setEventsChannel({
      getConnectionState: mockGetConnectionState,
    });
  });

  it('reads the cached state on mount', async () => {
    const { result } = await renderConnection(connectedState);

    expect(result.current.status).toBe('connected');
    expect(result.current.models).toEqual(models);
    expect(result.current.isLoading).toBe(false);
  });

  it('falls back to disconnected/empty before the first read lands', () => {
    mockGetConnectionState.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useConnection());

    expect(result.current.status).toBe('disconnected');
    expect(result.current.models).toEqual([]);
    expect(result.current.isLoading).toBe(true);
  });

  it('mount-read failure → console.error, previous value kept, no longer loading', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { result } = await renderConnection(connectedState);

    mockGetConnectionState.mockRejectedValue(new Error('ipc down'));
    await act(async () => {
      emitDataChanged({ domain: 'models' });
      await flushPromises();
    });

    // A read failure must never blank a populated view.
    expect(result.current.status).toBe('connected');
    expect(result.current.models).toEqual(models);
    expect(result.current.isLoading).toBe(false);
    expect(spy).toHaveBeenCalledWith('Failed to load connection state from main process:', expect.any(Error));
    spy.mockRestore();
  });

  it('data:changed (models) re-reads; another domain does not', async () => {
    const { result } = await renderConnection({ status: 'connecting', models });

    await act(async () => {
      emitDataChanged({ domain: 'settings' });
      await flushPromises();
    });
    expect(mockGetConnectionState).toHaveBeenCalledTimes(1); // wrong domain — ignored

    await emitModels(connectedState);
    expect(mockGetConnectionState).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('connected');
    expect(result.current.models).toEqual(models);
  });

  it('disconnected broadcast lands with an empty model list', async () => {
    const { result } = await renderConnection(connectedState);

    await emitModels(disconnectedState);
    expect(result.current.status).toBe('disconnected');
    expect(result.current.models).toEqual([]);
  });
});
