import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { McpServer, McpServerStatus, NewMcpServerInput } from '../types.js';

const mockIpcMain = {
  on: vi.fn(),
  handle: vi.fn(),
};

const mockDb = {
  getAllMcpServers: vi.fn(),
  addMcpServer: vi.fn(),
  updateMcpServer: vi.fn(),
  deleteMcpServer: vi.fn(),
  getMcpServer: vi.fn(),
  setMcpServerEnabled: vi.fn(),
};

const mockMcpManager = {
  connect: vi.fn(),
  disconnect: vi.fn(),
  getStatuses: vi.fn(),
};

vi.mock('electron', () => ({
  ipcMain: mockIpcMain,
}));

vi.mock('../mcp/mcp.data.js', () => mockDb);
vi.mock('../mcp/mcp.js', () => ({
  mcpManager: mockMcpManager,
}));

const { registerMcpHandlers } = await import('./mcp.js');

const stdioInput = (over: Partial<NewMcpServerInput> = {}): NewMcpServerInput => ({
  name: 'Echo',
  type: 'stdio',
  command: 'node echo-server.mjs',
  enabled: true,
  ...over,
});

const server = (over: Partial<McpServer> = {}): McpServer => ({
  id: 'srv-1',
  name: 'Echo',
  type: 'stdio',
  command: 'node echo-server.mjs',
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const status = (over: Partial<McpServerStatus> = {}): McpServerStatus => ({
  serverId: 'srv-1',
  status: 'connected',
  ...over,
});

const getHandler = (channel: string): ((...args: unknown[]) => unknown) | undefined =>
  mockIpcMain.handle.mock.calls.find((call: unknown[]) => call[0] === channel)?.[1] as
    | ((...args: unknown[]) => unknown)
    | undefined;

describe('MCP IPC handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registerMcpHandlers();
  });

  it('mcp:list returns all servers from the DB', async () => {
    mockDb.getAllMcpServers.mockReturnValue([server()]);
    const handler = getHandler('mcp:list');
    expect(handler).toBeDefined();
    expect(handler?.(null)).toEqual([server()]);
  });

  it('mcp:list wraps DB failures in a real Error', async () => {
    mockDb.getAllMcpServers.mockImplementation(() => {
      throw new Error('db down');
    });
    const handler = getHandler('mcp:list');
    expect(() => handler?.(null)).toThrow('Failed to list MCP servers');
  });

  it('mcp:add persists and connects when enabled, passing env + apiKey through to the DB verbatim', async () => {
    const added = server({ env: { FOO: 'bar' }, apiKey: 'sk-1' });
    mockDb.addMcpServer.mockReturnValue(added);
    mockMcpManager.connect.mockResolvedValue(status());
    const input = stdioInput({ env: { FOO: 'bar' }, apiKey: 'sk-1' });
    const handler = getHandler('mcp:add');
    expect(handler?.(null, input)).toEqual(added);
    expect(mockDb.addMcpServer).toHaveBeenCalledWith(input);
    expect(mockMcpManager.connect).toHaveBeenCalledWith(added);
  });

  it('mcp:add persists but does not connect when disabled', async () => {
    const added = server({ enabled: false });
    mockDb.addMcpServer.mockReturnValue(added);
    const handler = getHandler('mcp:add');
    expect(handler?.(null, stdioInput({ enabled: false }))).toEqual(added);
    expect(mockMcpManager.connect).not.toHaveBeenCalled();
  });

  it('mcp:add rejects when the DB insert fails', async () => {
    mockDb.addMcpServer.mockImplementation(() => {
      throw new Error('insert failed');
    });
    const handler = getHandler('mcp:add');
    expect(() => handler?.(null, stdioInput())).toThrow('Failed to add MCP server');
  });

  it('mcp:add rejects invalid input without reaching the DB', async () => {
    const handler = getHandler('mcp:add');
    expect(() => handler?.(null, stdioInput({ name: '' }))).toThrow('Invalid MCP server config');
    expect(mockDb.addMcpServer).not.toHaveBeenCalled();
  });

  it('mcp:update happy path (enabled): persists, disconnects, reconnects with the updated config', async () => {
    const updated = server({ name: 'Renamed', command: 'node renamed.js' });
    mockDb.updateMcpServer.mockReturnValue(updated);
    mockMcpManager.disconnect.mockResolvedValue(undefined);
    mockMcpManager.connect.mockResolvedValue(status());
    const handler = getHandler('mcp:update');
    await expect(handler?.(null, 'srv-1', stdioInput({ name: 'Renamed' }))).resolves.toEqual(updated);
    expect(mockDb.updateMcpServer).toHaveBeenCalledWith('srv-1', stdioInput({ name: 'Renamed' }));
    expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
    expect(mockMcpManager.connect).toHaveBeenCalledWith(updated);
  });

  it('mcp:update disabled server: disconnects but does not connect', async () => {
    const updated = server({ enabled: false });
    mockDb.updateMcpServer.mockReturnValue(updated);
    mockMcpManager.disconnect.mockResolvedValue(undefined);
    const handler = getHandler('mcp:update');
    await expect(handler?.(null, 'srv-1', stdioInput({ enabled: false }))).resolves.toEqual(updated);
    expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
    expect(mockMcpManager.connect).not.toHaveBeenCalled();
  });

  it('mcp:update unknown id → rejects with "MCP server not found"', async () => {
    mockDb.updateMcpServer.mockReturnValue(null);
    const handler = getHandler('mcp:update');
    await expect(handler?.(null, 'ghost', stdioInput())).rejects.toThrow('MCP server not found: ghost');
    expect(mockMcpManager.connect).not.toHaveBeenCalled();
  });

  it('mcp:update wraps DB failures in a real Error', async () => {
    mockDb.updateMcpServer.mockImplementation(() => {
      throw new Error('update failed');
    });
    const handler = getHandler('mcp:update');
    // The handler is async (it awaits the disconnect) — assert on the
    // rejection, not a synchronous throw.
    await expect(handler?.(null, 'srv-1', stdioInput())).rejects.toThrow('Failed to update MCP server');
  });

  it('mcp:update rejects invalid input without reaching the DB', async () => {
    const handler = getHandler('mcp:update');
    await expect(handler?.(null, 'srv-1', stdioInput({ command: undefined }))).rejects.toThrow(
      'Invalid MCP server config',
    );
    expect(mockDb.updateMcpServer).not.toHaveBeenCalled();
  });

  it('mcp:delete disconnects (ignoring errors) and deletes', async () => {
    mockMcpManager.disconnect.mockRejectedValue(new Error('not connected'));
    const handler = getHandler('mcp:delete');
    await expect(handler?.(null, 'srv-1')).resolves.toBeUndefined();
    expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
    expect(mockDb.deleteMcpServer).toHaveBeenCalledWith('srv-1');
  });

  it('mcp:setEnabled true: guards on db.getMcpServer, persists, connects', async () => {
    mockDb.getMcpServer.mockReturnValue(server());
    const handler = getHandler('mcp:setEnabled');
    await expect(handler?.(null, 'srv-1', true)).resolves.toBeUndefined();
    expect(mockDb.getMcpServer).toHaveBeenCalledWith('srv-1');
    expect(mockDb.setMcpServerEnabled).toHaveBeenCalledWith('srv-1', true);
    expect(mockMcpManager.connect).toHaveBeenCalledWith(server({ enabled: true }));
  });

  it('mcp:setEnabled false: disconnects', async () => {
    mockDb.getMcpServer.mockReturnValue(server({ enabled: true }));
    mockMcpManager.disconnect.mockResolvedValue(undefined);
    const handler = getHandler('mcp:setEnabled');
    await expect(handler?.(null, 'srv-1', false)).resolves.toBeUndefined();
    expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
  });

  it('mcp:setEnabled rejects for an unknown id (null guard)', async () => {
    mockDb.getMcpServer.mockReturnValue(null);
    const handler = getHandler('mcp:setEnabled');
    await expect(handler?.(null, 'ghost', true)).rejects.toThrow('MCP server not found: ghost');
    expect(mockMcpManager.connect).not.toHaveBeenCalled();
  });

  it('mcp:status returns manager statuses', async () => {
    const statuses = [status(), status({ serverId: 'srv-2', status: 'error' })];
    mockMcpManager.getStatuses.mockReturnValue(statuses);
    const handler = getHandler('mcp:status');
    expect(handler?.(null)).toEqual(statuses);
  });

  it('mcp:connect guards on the DB and returns the manager status', async () => {
    mockDb.getMcpServer.mockReturnValue(server());
    mockMcpManager.connect.mockResolvedValue(status());
    const handler = getHandler('mcp:connect');
    await expect(handler?.(null, 'srv-1')).resolves.toEqual(status());
    expect(mockMcpManager.connect).toHaveBeenCalledWith(server());
  });

  it('mcp:connect rejects for an unknown id (null guard)', async () => {
    mockDb.getMcpServer.mockReturnValue(null);
    const handler = getHandler('mcp:connect');
    await expect(handler?.(null, 'ghost')).rejects.toThrow('MCP server not found: ghost');
  });

  it('mcp:disconnect delegates to the manager', async () => {
    mockMcpManager.disconnect.mockResolvedValue(undefined);
    const handler = getHandler('mcp:disconnect');
    await expect(handler?.(null, 'srv-1')).resolves.toBeUndefined();
    expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
  });
});
