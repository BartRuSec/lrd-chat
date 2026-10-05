import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { McpServer, McpServerStatus, NewMcpServerInput } from '../types.js';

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

vi.mock('./mcp.data.js', () => mockDb);
vi.mock('./mcp.manager.js', () => ({
  mcpManager: mockMcpManager,
}));

const mcp = await import('./mcp.js');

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

/**
 * This module's own `mcp:*` orchestration — moved here from `ipc/`,
 * which is now just `registerEvents(MCP_EVENTS)` (no logic left to test
 * there). Every case below used to be exercised through the IPC handler
 * mock; now it calls the real exported function directly.
 */
describe('mcp orchestration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('listServers', () => {
    it('returns all servers from the DB', () => {
      mockDb.getAllMcpServers.mockReturnValue([server()]);
      expect(mcp.listServers()).toEqual([server()]);
    });

    it('wraps DB failures in a real Error', () => {
      mockDb.getAllMcpServers.mockImplementation(() => {
        throw new Error('db down');
      });
      expect(() => mcp.listServers()).toThrow('Failed to list MCP servers');
    });
  });

  describe('addServer', () => {
    it('persists and connects when enabled, passing env + apiKey through to the DB verbatim', () => {
      const added = server({ env: { FOO: 'bar' }, apiKey: 'sk-1' });
      mockDb.addMcpServer.mockReturnValue(added);
      mockMcpManager.connect.mockResolvedValue(status());
      const input = stdioInput({ env: { FOO: 'bar' }, apiKey: 'sk-1' });

      expect(mcp.addServer(input)).toEqual(added);

      expect(mockDb.addMcpServer).toHaveBeenCalledWith(input);
      expect(mockMcpManager.connect).toHaveBeenCalledWith(added);
    });

    it('persists but does not connect when disabled', () => {
      const added = server({ enabled: false });
      mockDb.addMcpServer.mockReturnValue(added);

      expect(mcp.addServer(stdioInput({ enabled: false }))).toEqual(added);

      expect(mockMcpManager.connect).not.toHaveBeenCalled();
    });

    it('rejects when the DB insert fails', () => {
      mockDb.addMcpServer.mockImplementation(() => {
        throw new Error('insert failed');
      });
      expect(() => mcp.addServer(stdioInput())).toThrow('Failed to add MCP server');
    });

    it('rejects invalid input without reaching the DB', () => {
      expect(() => mcp.addServer(stdioInput({ name: '' }))).toThrow('Invalid MCP server config');
      expect(mockDb.addMcpServer).not.toHaveBeenCalled();
    });
  });

  describe('updateServer', () => {
    it('happy path (enabled): persists, disconnects, reconnects with the updated config', async () => {
      const updated = server({ name: 'Renamed', command: 'node renamed.js' });
      mockDb.updateMcpServer.mockReturnValue(updated);
      mockMcpManager.disconnect.mockResolvedValue(undefined);
      mockMcpManager.connect.mockResolvedValue(status());

      await expect(mcp.updateServer('srv-1', stdioInput({ name: 'Renamed' }))).resolves.toEqual(updated);

      expect(mockDb.updateMcpServer).toHaveBeenCalledWith('srv-1', stdioInput({ name: 'Renamed' }));
      expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
      expect(mockMcpManager.connect).toHaveBeenCalledWith(updated);
    });

    it('disabled server: disconnects but does not connect', async () => {
      const updated = server({ enabled: false });
      mockDb.updateMcpServer.mockReturnValue(updated);
      mockMcpManager.disconnect.mockResolvedValue(undefined);

      await expect(mcp.updateServer('srv-1', stdioInput({ enabled: false }))).resolves.toEqual(updated);

      expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
      expect(mockMcpManager.connect).not.toHaveBeenCalled();
    });

    it('unknown id → rejects with "MCP server not found"', async () => {
      mockDb.updateMcpServer.mockReturnValue(null);

      await expect(mcp.updateServer('ghost', stdioInput())).rejects.toThrow('MCP server not found: ghost');

      expect(mockMcpManager.connect).not.toHaveBeenCalled();
    });

    it('wraps DB failures in a real Error', async () => {
      mockDb.updateMcpServer.mockImplementation(() => {
        throw new Error('update failed');
      });
      await expect(mcp.updateServer('srv-1', stdioInput())).rejects.toThrow('Failed to update MCP server');
    });

    it('rejects invalid input without reaching the DB', async () => {
      await expect(mcp.updateServer('srv-1', stdioInput({ command: undefined }))).rejects.toThrow(
        'Invalid MCP server config',
      );
      expect(mockDb.updateMcpServer).not.toHaveBeenCalled();
    });
  });

  describe('deleteServer', () => {
    it('disconnects (ignoring errors) and deletes', async () => {
      mockMcpManager.disconnect.mockRejectedValue(new Error('not connected'));

      await expect(mcp.deleteServer('srv-1')).resolves.toBeUndefined();

      expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
      expect(mockDb.deleteMcpServer).toHaveBeenCalledWith('srv-1');
    });
  });

  describe('setServerEnabled', () => {
    it('true: guards on db.getMcpServer, persists, connects', async () => {
      mockDb.getMcpServer.mockReturnValue(server());

      await expect(mcp.setServerEnabled('srv-1', true)).resolves.toBeUndefined();

      expect(mockDb.getMcpServer).toHaveBeenCalledWith('srv-1');
      expect(mockDb.setMcpServerEnabled).toHaveBeenCalledWith('srv-1', true);
      expect(mockMcpManager.connect).toHaveBeenCalledWith(server({ enabled: true }));
    });

    it('false: disconnects', async () => {
      mockDb.getMcpServer.mockReturnValue(server({ enabled: true }));
      mockMcpManager.disconnect.mockResolvedValue(undefined);

      await expect(mcp.setServerEnabled('srv-1', false)).resolves.toBeUndefined();

      expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
    });

    it('rejects for an unknown id (null guard)', async () => {
      mockDb.getMcpServer.mockReturnValue(null);

      await expect(mcp.setServerEnabled('ghost', true)).rejects.toThrow('MCP server not found: ghost');

      expect(mockMcpManager.connect).not.toHaveBeenCalled();
    });
  });

  describe('getServerStatuses', () => {
    it('returns manager statuses', () => {
      const statuses = [status(), status({ serverId: 'srv-2', status: 'error' })];
      mockMcpManager.getStatuses.mockReturnValue(statuses);
      expect(mcp.getServerStatuses()).toEqual(statuses);
    });
  });

  describe('connectServer', () => {
    it('guards on the DB and returns the manager status', async () => {
      mockDb.getMcpServer.mockReturnValue(server());
      mockMcpManager.connect.mockResolvedValue(status());

      await expect(mcp.connectServer('srv-1')).resolves.toEqual(status());

      expect(mockMcpManager.connect).toHaveBeenCalledWith(server());
    });

    it('rejects for an unknown id (null guard)', async () => {
      mockDb.getMcpServer.mockReturnValue(null);
      await expect(mcp.connectServer('ghost')).rejects.toThrow('MCP server not found: ghost');
    });
  });

  describe('disconnectServer', () => {
    it('delegates to the manager', async () => {
      mockMcpManager.disconnect.mockResolvedValue(undefined);

      await expect(mcp.disconnectServer('srv-1')).resolves.toBeUndefined();

      expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
    });
  });
});
