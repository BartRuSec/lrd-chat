import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from '@testing-library/react';
import { MCP_SETTLE_POLL_INTERVAL_MS } from '@lrdchat/constants';
import { useMcpStore } from './mcpStore';
import { useUiStore } from './uiStore';
import type { McpServer, McpServerStatus, NewMcpServerInput } from '../types';

const mockMcpList = vi.fn();
const mockMcpStatus = vi.fn();
const mockMcpAdd = vi.fn();
const mockMcpUpdate = vi.fn();
const mockMcpDelete = vi.fn();
const mockMcpSetEnabled = vi.fn();
const mockMcpConnect = vi.fn();

vi.stubGlobal('electron', {
  mcpList: mockMcpList,
  mcpStatus: mockMcpStatus,
  mcpAdd: mockMcpAdd,
  mcpUpdate: mockMcpUpdate,
  mcpDelete: mockMcpDelete,
  mcpSetEnabled: mockMcpSetEnabled,
  mcpConnect: mockMcpConnect,
});

const server: McpServer = {
  id: 's1',
  name: 'Echo',
  type: 'stdio',
  command: 'node echo.js',
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
};

const connectedStatus: McpServerStatus = { serverId: 's1', status: 'connected' };
const connectingStatus: McpServerStatus = { serverId: 's1', status: 'connecting' };

const newInput: NewMcpServerInput = { name: 'Echo', type: 'stdio', command: 'node echo.js', enabled: true };

describe('mcpStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    act(() => {
      useMcpStore.setState({
        servers: [],
        statuses: new Map(),
        isLoading: false,
        polling: false,
      });
      useUiStore.setState({ toasts: [] });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('loadServers populates servers and the statuses map', async () => {
    mockMcpList.mockResolvedValue([server]);
    mockMcpStatus.mockResolvedValue([connectedStatus]);

    await act(async () => {
      await useMcpStore.getState().loadServers();
    });

    const state = useMcpStore.getState();
    expect(state.servers).toEqual([server]);
    expect(state.statuses.get('s1')).toEqual(connectedStatus);
    expect(state.isLoading).toBe(false);
  });

  it('loadServers surfaces a failing list call as console.error, not a throw', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockMcpList.mockRejectedValue(new Error('ipc down'));

    await act(async () => {
      await expect(useMcpStore.getState().loadServers()).resolves.toBeUndefined();
    });

    expect(useMcpStore.getState().isLoading).toBe(false);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('addServer persists, reloads and reports success', async () => {
    mockMcpAdd.mockResolvedValue(server);
    mockMcpList.mockResolvedValue([server]);
    mockMcpStatus.mockResolvedValue([]);

    let saved: boolean | undefined;
    await act(async () => {
      saved = await useMcpStore.getState().addServer(newInput);
    });

    expect(mockMcpAdd).toHaveBeenCalledWith(newInput);
    expect(mockMcpList).toHaveBeenCalled(); // reload
    expect(saved).toBe(true);
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  it('addServer raises an error toast and reports failure', async () => {
    mockMcpAdd.mockRejectedValue(new Error('Duplicate server name'));

    let saved: boolean | undefined;
    await act(async () => {
      saved = await useMcpStore.getState().addServer(newInput);
    });

    expect(saved).toBe(false);
    expect(useUiStore.getState().toasts[useUiStore.getState().toasts.length - 1]).toMatchObject({
      severity: 'error',
      message: 'Duplicate server name',
    });
  });

  it('addServer passes env (stdio) and apiKey (http) fields through to mcpAdd verbatim', async () => {
    mockMcpAdd.mockResolvedValue(server);
    mockMcpList.mockResolvedValue([server]);
    mockMcpStatus.mockResolvedValue([]);

    const input: NewMcpServerInput = {
      name: 'Echo',
      type: 'stdio',
      command: 'node echo.js',
      env: { KEY: 'value' },
      apiKey: 'sk-x',
      enabled: true,
    };
    await act(async () => {
      await useMcpStore.getState().addServer(input);
    });

    expect(mockMcpAdd).toHaveBeenCalledWith(input);
  });

  it('addServer passes maxToolCalls: 0 through to mcpAdd verbatim (falsy value must not collapse)', async () => {
    mockMcpAdd.mockResolvedValue(server);
    mockMcpList.mockResolvedValue([server]);
    mockMcpStatus.mockResolvedValue([]);

    await act(async () => {
      await useMcpStore.getState().addServer({ ...newInput, maxToolCalls: 0 });
    });

    expect(mockMcpAdd).toHaveBeenCalledWith({ ...newInput, maxToolCalls: 0 });
  });

  it('removeServer deletes via IPC and reloads', async () => {
    mockMcpDelete.mockResolvedValue(undefined);
    mockMcpList.mockResolvedValue([]);
    mockMcpStatus.mockResolvedValue([]);

    await act(async () => {
      await useMcpStore.getState().removeServer('s1');
    });

    expect(mockMcpDelete).toHaveBeenCalledWith('s1');
    expect(mockMcpList).toHaveBeenCalled();
  });

  it('setEnabled toggles via IPC with the enabled flag', async () => {
    mockMcpSetEnabled.mockResolvedValue(connectedStatus);
    mockMcpList.mockResolvedValue([]);
    mockMcpStatus.mockResolvedValue([]);

    await act(async () => {
      await useMcpStore.getState().setEnabled('s1', false);
    });

    expect(mockMcpSetEnabled).toHaveBeenCalledWith('s1', false);
  });

  it('refreshStatus replaces the statuses map', async () => {
    mockMcpStatus.mockResolvedValue([connectedStatus]);

    await act(async () => {
      await useMcpStore.getState().refreshStatus();
    });

    expect(useMcpStore.getState().statuses.get('s1')).toEqual(connectedStatus);
  });

  it('applyStatus upserts a single status without touching others', () => {
    act(() => {
      useMcpStore.getState().applyStatus({ serverId: 's2', status: 'disconnected' });
      useMcpStore.getState().applyStatus(connectedStatus);
    });

    const statuses = useMcpStore.getState().statuses;
    expect(statuses.get('s1')).toEqual(connectedStatus);
    expect(statuses.get('s2')).toEqual({ serverId: 's2', status: 'disconnected' });
  });

  it('updateServer persists via mcpUpdate, reloads, and raises no toast', async () => {
    mockMcpUpdate.mockResolvedValue(server);
    mockMcpList.mockResolvedValue([server]);
    mockMcpStatus.mockResolvedValue([connectedStatus]);

    await act(async () => {
      await useMcpStore.getState().updateServer('s1', newInput);
    });

    expect(mockMcpUpdate).toHaveBeenCalledWith('s1', newInput);
    expect(mockMcpList).toHaveBeenCalled(); // reload
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  it('updateServer raises an error toast and reports failure', async () => {
    mockMcpUpdate.mockRejectedValue(new Error('boom-update'));

    let saved: boolean | undefined;
    await act(async () => {
      saved = await useMcpStore.getState().updateServer('s1', newInput);
    });

    expect(saved).toBe(false);
    expect(useUiStore.getState().toasts[useUiStore.getState().toasts.length - 1]).toMatchObject({ severity: 'error', message: 'boom-update' });
  });

  it('connectServer connects via mcpConnect and reloads statuses', async () => {
    mockMcpConnect.mockResolvedValue(connectedStatus);
    mockMcpList.mockResolvedValue([server]);
    mockMcpStatus.mockResolvedValue([connectedStatus]);

    await act(async () => {
      await useMcpStore.getState().connectServer('s1');
    });

    expect(mockMcpConnect).toHaveBeenCalledWith('s1');
    expect(mockMcpList).toHaveBeenCalled();
    expect(useMcpStore.getState().statuses.get('s1')).toEqual(connectedStatus);
  });

  it('connectServer surfaces a rejection as console.error, not a throw', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockMcpConnect.mockRejectedValue(new Error('ipc down'));

    await act(async () => {
      await expect(useMcpStore.getState().connectServer('s1')).resolves.toBeUndefined();
    });

    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('refreshUntilSettled returns immediately when no status is connecting', async () => {
    act(() => {
      useMcpStore.setState({ statuses: new Map([['s1', connectedStatus]]) });
    });
    await act(async () => {
      await useMcpStore.getState().refreshUntilSettled();
    });
    expect(mockMcpStatus).not.toHaveBeenCalled();
    expect(useMcpStore.getState().polling).toBe(false);
  });

  it('refreshUntilSettled polls on the interval while connecting and stops once settled', async () => {
    vi.useFakeTimers();
    mockMcpStatus.mockResolvedValue([connectingStatus]);
    act(() => {
      useMcpStore.setState({ statuses: new Map([['s1', connectingStatus]]) });
    });

    const promise = useMcpStore.getState().refreshUntilSettled();
    await vi.advanceTimersByTimeAsync(MCP_SETTLE_POLL_INTERVAL_MS); // poll 1 → still connecting
    expect(mockMcpStatus).toHaveBeenCalledTimes(1);
    mockMcpStatus.mockResolvedValue([connectedStatus]);
    await vi.advanceTimersByTimeAsync(MCP_SETTLE_POLL_INTERVAL_MS); // poll 2 → settled → stop
    await act(async () => {
      await promise;
    });
    expect(mockMcpStatus).toHaveBeenCalledTimes(2);
    expect(useMcpStore.getState().polling).toBe(false);
    expect(useMcpStore.getState().statuses.get('s1')).toEqual(connectedStatus);
  });

  it('refreshUntilSettled stops at the cap when a status stays connecting', async () => {
    vi.useFakeTimers();
    mockMcpStatus.mockResolvedValue([connectingStatus]);
    act(() => {
      useMcpStore.setState({ statuses: new Map([['s1', connectingStatus]]) });
    });

    const promise = useMcpStore.getState().refreshUntilSettled();
    // Advance timers in a loop past the cap (14 × 1.5 s = 21 s > the 20 s
    // MCP_SETTLE_POLL_CAP_MS) — the bounded poll must be observed to stop.
    for (let i = 0; i < 14; i++) {
      await vi.advanceTimersByTimeAsync(MCP_SETTLE_POLL_INTERVAL_MS);
    }
    await act(async () => {
      await promise;
    });
    const callsAfterCap = mockMcpStatus.mock.calls.length;
    expect(callsAfterCap).toBeLessThanOrEqual(14);
    // No further polls after the cap — the count is unchanged 30 s later.
    await vi.advanceTimersByTimeAsync(30000);
    expect(mockMcpStatus.mock.calls.length).toBe(callsAfterCap);
    expect(useMcpStore.getState().polling).toBe(false);
  });

  it('loadServers on mount settles a connecting status to connected (stuck-yellow regression)', async () => {
    vi.useFakeTimers();
    mockMcpList.mockResolvedValue([server]);
    let statusCalls = 0;
    mockMcpStatus.mockImplementation(() => {
      statusCalls += 1;
      // The loadServers fetch sees `connecting`; the settle-poll fetch sees `connected`.
      return Promise.resolve(statusCalls === 1 ? [connectingStatus] : [connectedStatus]);
    });

    const loadPromise = useMcpStore.getState().loadServers();
    await vi.advanceTimersByTimeAsync(MCP_SETTLE_POLL_INTERVAL_MS);
    await act(async () => {
      await loadPromise;
    });
    expect(mockMcpStatus).toHaveBeenCalledTimes(2);
    expect(useMcpStore.getState().statuses.get('s1')).toEqual(connectedStatus);
    expect(useMcpStore.getState().polling).toBe(false);
  });

  it('concurrent refreshUntilSettled calls are single-flight (no poll duplication)', async () => {
    vi.useFakeTimers();
    mockMcpStatus.mockResolvedValue([connectingStatus]);
    act(() => {
      useMcpStore.setState({ statuses: new Map([['s1', connectingStatus]]) });
    });

    const first = useMcpStore.getState().refreshUntilSettled();
    const second = useMcpStore.getState().refreshUntilSettled(); // no-op while the first polls
    for (let i = 0; i < 14; i++) {
      await vi.advanceTimersByTimeAsync(MCP_SETTLE_POLL_INTERVAL_MS);
    }
    await act(async () => {
      await first;
      await second;
    });
    // 14 polls at most — a duplicated poller would double the count.
    expect(mockMcpStatus.mock.calls.length).toBeLessThanOrEqual(14);
    expect(useMcpStore.getState().polling).toBe(false);
  });

  it('all actions no-op when window.electron is absent', async () => {
    const saved = (globalThis as Record<string, unknown>).electron;
    vi.stubGlobal('electron', undefined);

    await act(async () => {
      await useMcpStore.getState().loadServers();
      await useMcpStore.getState().addServer(newInput);
      await useMcpStore.getState().updateServer('s1', newInput);
      await useMcpStore.getState().removeServer('s1');
      await useMcpStore.getState().setEnabled('s1', true);
      await useMcpStore.getState().connectServer('s1');
    });

    expect(mockMcpList).not.toHaveBeenCalled();
    expect(mockMcpAdd).not.toHaveBeenCalled();
    expect(mockMcpUpdate).not.toHaveBeenCalled();
    expect(mockMcpConnect).not.toHaveBeenCalled();
    vi.stubGlobal('electron', saved);
  });
});
