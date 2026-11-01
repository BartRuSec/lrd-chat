import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useMcp } from './useMcp';
import { useUiStore } from '../stores/uiStore';
import type { McpServerView, McpServerStatus, NewMcpServerInput } from '../types';
import { setEventsChannel, emitDataChanged } from '../test/eventsChannel';

const mockMcpList = vi.fn();
const mockMcpStatus = vi.fn();
const mockMcpAdd = vi.fn();
const mockMcpUpdate = vi.fn();
const mockMcpDelete = vi.fn();
const mockMcpSetEnabled = vi.fn();
const mockMcpConnect = vi.fn();
const mockMcpAcceptCert = vi.fn();
const mockMcpRejectCert = vi.fn();
const mockMcpTrustCert = vi.fn();
const mockMcpImport = vi.fn();

const server: McpServerView = {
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

const flushPromises = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Simulates the main process's `data:changed` broadcast for the mcp domain:
 * mounted hooks re-read list + status, and the next `mcp:list` / `mcp:status`
 * answers with `servers` / `statuses`.
 */
const emitMcp = async (servers: McpServerView[], statuses: McpServerStatus[]): Promise<void> => {
  mockMcpList.mockResolvedValue(servers);
  mockMcpStatus.mockResolvedValue(statuses);
  await act(async () => {
    emitDataChanged({ domain: 'mcp' });
    await flushPromises();
  });
};

describe('useMcp (mcp fetch hook)', () => {
  /** Renders the hook with seeded list + status and waits for the mount fetch to land. */
  const renderMcp = async (servers: McpServerView[], statuses: McpServerStatus[]) => {
    mockMcpList.mockResolvedValue(servers);
    mockMcpStatus.mockResolvedValue(statuses);
    const rendered = renderHook(() => useMcp());
    await act(async () => {
      await flushPromises();
    });
    return rendered;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    act(() => {
      useUiStore.setState({ toasts: [] });
    });
    setEventsChannel({
      mcpList: mockMcpList,
      mcpStatus: mockMcpStatus,
      mcpAdd: mockMcpAdd,
      mcpUpdate: mockMcpUpdate,
      mcpDelete: mockMcpDelete,
      mcpSetEnabled: mockMcpSetEnabled,
      mcpConnect: mockMcpConnect,
      mcpAcceptCert: mockMcpAcceptCert,
      mcpRejectCert: mockMcpRejectCert,
      mcpTrustCert: mockMcpTrustCert,
      mcpImport: mockMcpImport,
    });
  });

  it('loads on mount — servers + statuses map', async () => {
    const { result } = await renderMcp([server], [connectedStatus]);

    expect(result.current.servers).toEqual([server]);
    expect(result.current.statuses?.get('s1')).toEqual(connectedStatus);
    expect(result.current.isLoading).toBe(false);
  });

  it('mount-load failure → console.error, servers stay empty, no longer loading', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockMcpList.mockRejectedValue(new Error('ipc down'));
    mockMcpStatus.mockResolvedValue([]);
    const { result } = renderHook(() => useMcp());
    await act(async () => {
      await flushPromises();
    });

    expect(result.current.servers).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    expect(spy).toHaveBeenCalledWith('Failed to load MCP servers from main process:', expect.any(Error));
    spy.mockRestore();
  });

  it('data:changed (mcp) re-reads; another domain does not', async () => {
    const { result } = await renderMcp([server], [connectingStatus]);

    await act(async () => {
      emitDataChanged({ domain: 'settings' });
      await flushPromises();
    });
    expect(mockMcpList).toHaveBeenCalledTimes(1); // wrong domain — ignored

    await emitMcp([server], [connectedStatus]);
    expect(mockMcpList).toHaveBeenCalledTimes(2);
    expect(result.current.statuses?.get('s1')).toEqual(connectedStatus);
  });

  it('stuck-yellow regression: a broadcast after the backend settles turns the status green (no poll)', async () => {
    const { result } = await renderMcp([server], [connectingStatus]);
    expect(result.current.statuses?.get('s1')?.status).toBe('connecting');

    await emitMcp([server], [connectedStatus]);
    expect(result.current.statuses?.get('s1')).toEqual(connectedStatus);
  });

  it('addServer persists, patches nothing locally, and reports success', async () => {
    const { result } = await renderMcp([server], []);
    mockMcpAdd.mockResolvedValue(server);

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.addServer(newInput);
    });

    expect(mockMcpAdd).toHaveBeenCalledWith(newInput);
    expect(saved).toBe(true);
    expect(useUiStore.getState().toasts).toHaveLength(0);
    // No reload on the invoke — the broadcast re-read is the only path.
    expect(mockMcpList).toHaveBeenCalledTimes(1);
    expect(result.current.servers).toEqual([server]);

    await emitMcp([server], []);
    expect(mockMcpList).toHaveBeenCalledTimes(2);
  });

  it('addServer raises an error toast and reports failure', async () => {
    const { result } = await renderMcp([], []);
    mockMcpAdd.mockRejectedValue(new Error('Duplicate server name'));

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.addServer(newInput);
    });

    expect(saved).toBe(false);
    expect(useUiStore.getState().toasts[useUiStore.getState().toasts.length - 1]).toMatchObject({
      severity: 'error',
      message: 'Duplicate server name',
    });
  });

  it('addServer passes env (stdio) and apiKey (http) fields through to mcpAdd verbatim', async () => {
    const { result } = await renderMcp([], []);
    mockMcpAdd.mockResolvedValue(server);

    const input: NewMcpServerInput = {
      name: 'Echo',
      type: 'stdio',
      command: 'node echo.js',
      env: { KEY: 'value' },
      apiKey: 'sk-x',
      enabled: true,
    };
    await act(async () => {
      await result.current.addServer(input);
    });

    expect(mockMcpAdd).toHaveBeenCalledWith(input);
  });

  it('addServer passes maxToolCalls: 0 through to mcpAdd verbatim (falsy value must not collapse)', async () => {
    const { result } = await renderMcp([], []);
    mockMcpAdd.mockResolvedValue(server);

    await act(async () => {
      await result.current.addServer({ ...newInput, maxToolCalls: 0 });
    });

    expect(mockMcpAdd).toHaveBeenCalledWith({ ...newInput, maxToolCalls: 0 });
  });

  it('removeServer deletes via IPC, patches nothing locally', async () => {
    const { result } = await renderMcp([server], [connectedStatus]);
    mockMcpDelete.mockResolvedValue(undefined);

    await act(async () => {
      await result.current.removeServer('s1');
    });

    expect(mockMcpDelete).toHaveBeenCalledWith('s1');
    // The row leaves the state only when the broadcast re-read lands.
    expect(result.current.servers).toEqual([server]);

    await emitMcp([], []);
    expect(result.current.servers).toEqual([]);
  });

  it('removeServer surfaces a rejection as console.error, not a throw', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockMcpDelete.mockRejectedValue(new Error('ipc down'));
    const { result } = await renderMcp([], []);

    await act(async () => {
      await expect(result.current.removeServer('s1')).resolves.toBeUndefined();
    });

    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('setEnabled toggles via IPC with the enabled flag', async () => {
    const { result } = await renderMcp([], []);
    mockMcpSetEnabled.mockResolvedValue(undefined);

    await act(async () => {
      await result.current.setEnabled('s1', false);
    });

    expect(mockMcpSetEnabled).toHaveBeenCalledWith('s1', false);
  });

  it('updateServer persists via mcpUpdate and raises no toast', async () => {
    const { result } = await renderMcp([], []);
    mockMcpUpdate.mockResolvedValue(server);

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.updateServer('s1', newInput);
    });

    expect(mockMcpUpdate).toHaveBeenCalledWith('s1', newInput);
    expect(saved).toBe(true);
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  it('updateServer raises an error toast and reports failure', async () => {
    const { result } = await renderMcp([], []);
    mockMcpUpdate.mockRejectedValue(new Error('boom-update'));

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.updateServer('s1', newInput);
    });

    expect(saved).toBe(false);
    expect(useUiStore.getState().toasts[useUiStore.getState().toasts.length - 1]).toMatchObject({ severity: 'error', message: 'boom-update' });
  });

  it('connectServer connects via mcpConnect and patches nothing locally', async () => {
    const { result } = await renderMcp([server], [connectingStatus]);
    mockMcpConnect.mockResolvedValue(connectedStatus);

    await act(async () => {
      await result.current.connectServer('s1');
    });

    expect(mockMcpConnect).toHaveBeenCalledWith('s1');
    expect(result.current.statuses?.get('s1')).toEqual(connectingStatus); // invoke response is not applied

    await emitMcp([server], [connectedStatus]);
    expect(result.current.statuses?.get('s1')).toEqual(connectedStatus);
  });

  it('cert actions call their channel and resolve to whether they succeeded', async () => {
    const { result } = await renderMcp([], []);
    mockMcpAcceptCert.mockResolvedValue(connectedStatus);
    mockMcpRejectCert.mockResolvedValue(undefined);
    mockMcpTrustCert.mockResolvedValue(connectedStatus);
    await act(async () => {
      expect(await result.current.acceptCert('s1', 'f'.repeat(64))).toBe(true);
      expect(await result.current.rejectCert('s1')).toBe(true);
      expect(await result.current.trustCert('s1')).toBe(true);
    });
    expect(mockMcpAcceptCert).toHaveBeenCalledWith('s1', 'f'.repeat(64));
    expect(mockMcpRejectCert).toHaveBeenCalledWith('s1');
    expect(mockMcpTrustCert).toHaveBeenCalledWith('s1');
  });

  it('a failing cert action toasts the error and resolves false', async () => {
    const { result } = await renderMcp([], []);
    mockMcpAcceptCert.mockRejectedValue(new Error('changed again'));
    await act(async () => {
      expect(await result.current.acceptCert('s1', 'x')).toBe(false);
    });
    expect(useUiStore.getState().toasts[useUiStore.getState().toasts.length - 1]).toMatchObject({ severity: 'error', message: 'changed again' });
  });

  it('connectServer surfaces a rejection as console.error, not a throw', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockMcpConnect.mockRejectedValue(new Error('ipc down'));
    const { result } = await renderMcp([], []);

    await act(async () => {
      await expect(result.current.connectServer('s1')).resolves.toBeUndefined();
    });

    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('importServers passes the JSON contents through to mcpImport and propagates rejections', async () => {
    const { result } = await renderMcp([], []);
    mockMcpImport.mockResolvedValue(undefined);
    await act(async () => {
      await result.current.importServers('{"mcpServers":{}}');
    });
    expect(mockMcpImport).toHaveBeenCalledWith('{"mcpServers":{}}');

    mockMcpImport.mockRejectedValue(new Error('bad json'));
    let thrown: unknown;
    await act(async () => {
      await result.current.importServers('nope').catch((e: unknown) => { thrown = e; });
    });
    expect(thrown).toEqual(new Error('bad json'));
  });
});
