import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from '@testing-library/react';
import { useMcpStore } from './mcpStore';
import type { McpServer, McpServerStatus, NewMcpServerInput } from '../types';

const mockMcpList = vi.fn();
const mockMcpStatus = vi.fn();
const mockMcpAdd = vi.fn();
const mockMcpDelete = vi.fn();
const mockMcpSetEnabled = vi.fn();

vi.stubGlobal('electron', {
  mcpList: mockMcpList,
  mcpStatus: mockMcpStatus,
  mcpAdd: mockMcpAdd,
  mcpDelete: mockMcpDelete,
  mcpSetEnabled: mockMcpSetEnabled,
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

const newInput: NewMcpServerInput = { name: 'Echo', type: 'stdio', command: 'node echo.js', enabled: true };

describe('mcpStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    act(() => {
      useMcpStore.setState({ servers: [], statuses: new Map(), isLoading: false, addError: null });
    });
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

  it('addServer persists, reloads and clears the error state', async () => {
    mockMcpAdd.mockResolvedValue(server);
    mockMcpList.mockResolvedValue([server]);
    mockMcpStatus.mockResolvedValue([]);
    act(() => {
      useMcpStore.setState({ addError: 'stale' });
    });

    await act(async () => {
      await useMcpStore.getState().addServer(newInput);
    });

    expect(mockMcpAdd).toHaveBeenCalledWith(newInput);
    expect(mockMcpList).toHaveBeenCalled(); // reload
    expect(useMcpStore.getState().addError).toBeNull();
  });

  it('addServer stores the rejection message in addError', async () => {
    mockMcpAdd.mockRejectedValue(new Error('Duplicate server name'));

    await act(async () => {
      await useMcpStore.getState().addServer(newInput);
    });

    expect(useMcpStore.getState().addError).toBe('Duplicate server name');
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

  it('clearAddError resets addError', () => {
    act(() => {
      useMcpStore.setState({ addError: 'x' });
      useMcpStore.getState().clearAddError();
    });
    expect(useMcpStore.getState().addError).toBeNull();
  });

  it('all actions no-op when window.electron is absent', async () => {
    const saved = (globalThis as Record<string, unknown>).electron;
    vi.stubGlobal('electron', undefined);

    await act(async () => {
      await useMcpStore.getState().loadServers();
      await useMcpStore.getState().addServer(newInput);
      await useMcpStore.getState().removeServer('s1');
      await useMcpStore.getState().setEnabled('s1', true);
    });

    expect(mockMcpList).not.toHaveBeenCalled();
    expect(mockMcpAdd).not.toHaveBeenCalled();
    vi.stubGlobal('electron', saved);
  });
});
