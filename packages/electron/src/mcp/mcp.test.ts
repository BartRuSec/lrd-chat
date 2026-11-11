import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { McpServer, McpServerStatus, McpServerView, NewMcpServerInput } from '../types.js';
import { serializeAllServersJson } from '@lrd-chat/shared/mcpConfigJson';

const mockDb = {
  getAllMcpServers: vi.fn(),
  addMcpServer: vi.fn(),
  updateMcpServer: vi.fn(),
  deleteMcpServer: vi.fn(),
  getMcpServer: vi.fn(),
  setMcpServerEnabled: vi.fn(),
  setPinnedKey: vi.fn(),
  setTlsPinned: vi.fn(),
};

const mockMcpManager = {
  connect: vi.fn(),
  disconnect: vi.fn(),
  remove: vi.fn(),
  getStatuses: vi.fn(),
};

vi.mock('./mcp.data.js', () => mockDb);
vi.mock('./mcp.manager.js', () => ({
  mcpManager: mockMcpManager,
}));

// The orchestration broadcasts `data:changed` after each persisted write —
// with no open windows in the test env the broadcast is a no-op.
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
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

/** The view shape the IPC layer returns — the full record. */
const view = (s: McpServer): McpServerView => s;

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
    it('returns all servers from the DB, apiKey included', () => {
      mockDb.getAllMcpServers.mockReturnValue([server(), server({ apiKey: 'sk-1' })]);
      expect(mcp.listServers()).toEqual([view(server()), view(server({ apiKey: 'sk-1' }))]);
    });

    it('lets DB failures propagate (the IPC context is applied by wrapIpc)', () => {
      mockDb.getAllMcpServers.mockImplementation(() => {
        throw new Error('db down');
      });
      expect(() => mcp.listServers()).toThrow('db down');
    });
  });

  describe('addServer', () => {
    it('persists and connects when enabled, passing env + apiKey through to the DB verbatim', () => {
      const added = server({ env: { FOO: 'bar' }, apiKey: 'sk-1' });
      mockDb.addMcpServer.mockReturnValue(added);
      mockMcpManager.connect.mockResolvedValue(status());
      const input = stdioInput({ env: { FOO: 'bar' }, apiKey: 'sk-1' });

      expect(mcp.addServer(input)).toEqual(view(added));

      expect(mockDb.addMcpServer).toHaveBeenCalledWith(input);
      expect(mockMcpManager.connect).toHaveBeenCalledWith(added);
    });

    it('persists but does not connect when disabled', () => {
      const added = server({ enabled: false });
      mockDb.addMcpServer.mockReturnValue(added);

      expect(mcp.addServer(stdioInput({ enabled: false }))).toEqual(view(added));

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

    it('rejects non-object input (null, array, string) before field validation', () => {
      expect(() => mcp.addServer(null as never)).toThrow('input must be an object');
      expect(() => mcp.addServer([] as never)).toThrow('input must be an object');
      expect(() => mcp.addServer('not an object' as never)).toThrow('input must be an object');
      expect(mockDb.addMcpServer).not.toHaveBeenCalled();
    });
  });

  describe('updateServer', () => {
    it('happy path (enabled): persists, disconnects, reconnects with the updated config', async () => {
      const updated = server({ name: 'Renamed', command: 'node renamed.js' });
      mockDb.updateMcpServer.mockReturnValue(updated);
      mockMcpManager.disconnect.mockResolvedValue(undefined);
      mockMcpManager.connect.mockResolvedValue(status());

      await expect(mcp.updateServer('srv-1', stdioInput({ name: 'Renamed' }))).resolves.toEqual(view(updated));

      expect(mockDb.updateMcpServer).toHaveBeenCalledWith('srv-1', stdioInput({ name: 'Renamed' }));
      expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
      expect(mockMcpManager.connect).toHaveBeenCalledWith(updated);
    });

    it('disabled server: disconnects but does not connect', async () => {
      const updated = server({ enabled: false });
      mockDb.updateMcpServer.mockReturnValue(updated);
      mockMcpManager.disconnect.mockResolvedValue(undefined);

      await expect(mcp.updateServer('srv-1', stdioInput({ enabled: false }))).resolves.toEqual(view(updated));

      expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
      expect(mockMcpManager.connect).not.toHaveBeenCalled();
    });

    it('unknown id → rejects with "MCP server not found"', async () => {
      mockDb.updateMcpServer.mockReturnValue(null);

      await expect(mcp.updateServer('ghost', stdioInput())).rejects.toThrow('MCP server not found: ghost');

      expect(mockMcpManager.connect).not.toHaveBeenCalled();
    });

    it('lets DB failures propagate (the IPC context is applied by wrapIpc)', async () => {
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

    it('rejects non-object input before field validation', async () => {
      await expect(mcp.updateServer('srv-1', null as never)).rejects.toThrow('input must be an object');
      await expect(mcp.updateServer('srv-1', [] as never)).rejects.toThrow('input must be an object');
      expect(mockDb.updateMcpServer).not.toHaveBeenCalled();
    });
  });

  describe('deleteServer', () => {
    it('removes the manager entry (ignoring errors) and deletes from the store', async () => {
      mockMcpManager.remove.mockRejectedValue(new Error('not connected'));

      await expect(mcp.deleteServer('srv-1')).resolves.toBeUndefined();

      // `remove` (disconnect + entry deletion) — a deleted server must not
      // keep a stale status/summary in the manager.
      expect(mockMcpManager.remove).toHaveBeenCalledWith('srv-1');
      expect(mockMcpManager.disconnect).not.toHaveBeenCalled();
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

  describe('listServerTools', () => {
    it('answers an enabled, connected server from the cache without reconnecting', async () => {
      mockDb.getMcpServer.mockReturnValue(server());
      mockMcpManager.getStatuses.mockReturnValue([status()]);
      await expect(mcp.listServerTools('srv-1')).resolves.toEqual(status());
      expect(mockMcpManager.connect).not.toHaveBeenCalled();
      expect(mockMcpManager.disconnect).not.toHaveBeenCalled();
    });

    it('connects an enabled server that is not connected and leaves it connected', async () => {
      mockDb.getMcpServer.mockReturnValue(server());
      mockMcpManager.getStatuses.mockReturnValue([status({ status: 'disconnected' })]);
      mockMcpManager.connect.mockResolvedValue(status());
      await expect(mcp.listServerTools('srv-1')).resolves.toEqual(status());
      expect(mockMcpManager.disconnect).not.toHaveBeenCalled();
    });

    it('probes a disabled server and disconnects it afterwards', async () => {
      mockDb.getMcpServer.mockReturnValue(server({ enabled: false }));
      mockMcpManager.connect.mockResolvedValue(status());
      mockMcpManager.disconnect.mockResolvedValue(undefined);
      await expect(mcp.listServerTools('srv-1')).resolves.toEqual(status());
      expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
    });

    it('still disconnects a disabled server when the connect throws', async () => {
      mockDb.getMcpServer.mockReturnValue(server({ enabled: false }));
      mockMcpManager.connect.mockRejectedValue(new Error('boom'));
      mockMcpManager.disconnect.mockResolvedValue(undefined);
      await expect(mcp.listServerTools('srv-1')).rejects.toThrow('boom');
      expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
    });

    it('rejects for an unknown id', async () => {
      mockDb.getMcpServer.mockReturnValue(null);
      await expect(mcp.listServerTools('ghost')).rejects.toThrow('MCP server not found: ghost');
    });
  });

  describe('certificate trust', () => {
    const pinnedServer = server({ id: 'srv-1', type: 'http', url: 'https://127.0.0.1:27124', tlsTrust: 'pinned', pinnedKeySha256: 'a'.repeat(64) });
    const change = { pinned: 'a'.repeat(64), presented: 'b'.repeat(64) };

    it('acceptCert pins the key the user saw and reconnects with it', async () => {
      mockDb.getMcpServer.mockReturnValue(pinnedServer);
      mockMcpManager.getStatuses.mockReturnValue([status({ status: 'error', certChange: change })]);
      mockMcpManager.connect.mockResolvedValue(status());
      await mcp.acceptCert('srv-1', change.presented);
      expect(mockDb.setPinnedKey).toHaveBeenCalledWith('srv-1', change.presented);
      expect(mockMcpManager.connect).toHaveBeenCalledWith({ ...pinnedServer, pinnedKeySha256: change.presented });
    });

    it('acceptCert refuses a fingerprint that is no longer the pending one', async () => {
      mockDb.getMcpServer.mockReturnValue(pinnedServer);
      mockMcpManager.getStatuses.mockReturnValue([status({ status: 'error', certChange: change })]);
      await expect(mcp.acceptCert('srv-1', 'c'.repeat(64))).rejects.toThrow(/changed again/);
      expect(mockDb.setPinnedKey).not.toHaveBeenCalled();
      expect(mockMcpManager.connect).not.toHaveBeenCalled();
    });

    it('acceptCert refuses when there is no pending change', async () => {
      mockDb.getMcpServer.mockReturnValue(pinnedServer);
      mockMcpManager.getStatuses.mockReturnValue([status()]);
      await expect(mcp.acceptCert('srv-1', change.presented)).rejects.toThrow(/no certificate change/);
    });

    it('rejectCert disables the server and keeps the old pin', async () => {
      mockDb.getMcpServer.mockReturnValue(pinnedServer);
      mockMcpManager.disconnect.mockResolvedValue(undefined);
      await mcp.rejectCert('srv-1');
      expect(mockDb.setMcpServerEnabled).toHaveBeenCalledWith('srv-1', false);
      expect(mockDb.setPinnedKey).not.toHaveBeenCalled();
      expect(mockMcpManager.disconnect).toHaveBeenCalledWith('srv-1');
    });

    it('trustCert switches to pinned trust and reconnects without a pin', async () => {
      const http = server({ type: 'http', url: 'https://127.0.0.1:27124' });
      mockDb.getMcpServer.mockReturnValue(http);
      mockMcpManager.connect.mockResolvedValue(status());
      await mcp.trustCert('srv-1');
      expect(mockDb.setTlsPinned).toHaveBeenCalledWith('srv-1');
      expect(mockMcpManager.connect).toHaveBeenCalledWith({ ...http, tlsTrust: 'pinned', pinnedKeySha256: undefined });
    });
  });

  describe('importServers', () => {
    const exportedDoc = (): string =>
      JSON.stringify({
        mcpServers: {
          Echo: { type: 'stdio', command: 'node echo-server.mjs', args: ['--flag'], env: { FOO: 'bar' } },
          Web: { type: 'http', url: 'https://mcp.example.com/sse', headers: { 'X-A': '1' }, apiKey: 'sk-1' },
        },
      });

    beforeEach(() => {
      mockDb.addMcpServer.mockImplementation(
        (input: NewMcpServerInput) =>
          server({
            id: `imp-${mockDb.addMcpServer.mock.calls.length}`,
            name: input.name,
            type: input.type,
            enabled: input.enabled,
            command: input.command,
            args: input.args,
            url: input.url,
            headers: input.headers,
            env: input.env,
            apiKey: input.apiKey,
            maxToolCalls: input.maxToolCalls,
            timeout: input.timeout,
          }),
      );
      mockMcpManager.connect.mockResolvedValue(status());
    });

    it('imports every entry from an exported document, enabled, with fire-and-forget connects', () => {
      mockDb.getAllMcpServers.mockReturnValue([]);

      const imported = mcp.importServers(exportedDoc());

      expect(imported).toHaveLength(2);
      expect(imported.map((s) => s.name)).toEqual(['Echo', 'Web']);
      expect(imported.every((s) => s.enabled)).toBe(true);
      expect(mockDb.addMcpServer).toHaveBeenCalledTimes(2);
      expect(mockDb.addMcpServer).toHaveBeenNthCalledWith(1, {
        name: 'Echo',
        type: 'stdio',
        command: 'node echo-server.mjs',
        args: ['--flag'],
        url: undefined,
        headers: undefined,
        env: { FOO: 'bar' },
        apiKey: undefined,
        enabled: true,
        allowAttachments: undefined,
        maxToolCalls: undefined,
        timeout: undefined,
      });
      expect(mockMcpManager.connect).toHaveBeenCalledTimes(2);
    });

    it('round-trips serializeAllServersJson (export → import)', () => {
      const doc = serializeAllServersJson([
        { name: 'Echo', type: 'stdio', command: 'node echo-server.mjs', maxToolCalls: 3 },
        { name: 'Web', type: 'http', url: 'https://x', allowAttachments: false },
      ]);
      mockDb.getAllMcpServers.mockReturnValue([]);

      const imported = mcp.importServers(doc);

      expect(mockDb.addMcpServer).toHaveBeenNthCalledWith(1, expect.objectContaining({ name: 'Echo', maxToolCalls: 3 }));
      expect(mockDb.addMcpServer).toHaveBeenNthCalledWith(2, expect.objectContaining({ name: 'Web', allowAttachments: false }));
      expect(imported).toHaveLength(2);
    });

    it('suffixed names: an existing "Echo" gets "Echo (2)"', () => {
      mockDb.getAllMcpServers.mockReturnValue([server({ name: 'Echo' })]);

      const imported = mcp.importServers(exportedDoc());

      expect(imported.map((s) => s.name)).toEqual(['Echo (2)', 'Web']);
    });

    it('skips taken suffixes: existing "Echo" + "Echo (2)" gets "Echo (3)"', () => {
      mockDb.getAllMcpServers.mockReturnValue([server({ name: 'Echo' }), server({ name: 'Echo (2)' })]);

      const imported = mcp.importServers(exportedDoc());

      expect(imported[0].name).toBe('Echo (3)');
    });

    it('never honours an "enabled" key in the document — imports come in enabled', () => {
      const doc = JSON.stringify({ mcpServers: { Echo: { type: 'stdio', command: 'node echo-server.mjs', enabled: false } } });
      mockDb.getAllMcpServers.mockReturnValue([]);

      const imported = mcp.importServers(doc);

      expect(imported[0].enabled).toBe(true);
      expect(mockDb.addMcpServer).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Echo', enabled: true }),
      );
      expect(mockMcpManager.connect).toHaveBeenCalledTimes(1);
    });

    it('names a nameless single-server document "Imported server"', () => {
      mockDb.getAllMcpServers.mockReturnValue([]);

      const imported = mcp.importServers('{ "command": "node s.js" }');

      expect(imported[0].name).toBe('Imported server');
    });

    it('rejects corrupt JSON without touching persistence', () => {
      mockDb.getAllMcpServers.mockReturnValue([]);

      expect(() => mcp.importServers('{ not json')).toThrow('Failed to import MCP servers:');
      expect(mockDb.addMcpServer).not.toHaveBeenCalled();
      expect(mockMcpManager.connect).not.toHaveBeenCalled();
    });

    it('rejects an empty mcpServers document', () => {
      expect(() => mcp.importServers('{ "mcpServers": {} }')).toThrow("No servers found under 'mcpServers'");
      expect(mockDb.addMcpServer).not.toHaveBeenCalled();
    });

    it('is all-or-nothing: an entry failing validation imports nothing', () => {
      const longName = 'x'.repeat(65);
      const doc = JSON.stringify({
        mcpServers: {
          Echo: { type: 'stdio', command: 'node echo-server.mjs' },
          [longName]: { type: 'stdio', command: 'node long-name.js' },
        },
      });
      mockDb.getAllMcpServers.mockReturnValue([]);

      expect(() => mcp.importServers(doc)).toThrow("Name must be 64 characters or fewer");
      expect(mockDb.addMcpServer).not.toHaveBeenCalled();
      expect(mockMcpManager.connect).not.toHaveBeenCalled();
    });

    it('wraps a persistence failure', () => {
      mockDb.getAllMcpServers.mockReturnValue([]);
      mockDb.addMcpServer.mockImplementation(() => {
        throw new Error('store down');
      });

      expect(() => mcp.importServers(exportedDoc())).toThrow('Failed to import MCP servers: Error: store down');
      expect(mockMcpManager.connect).not.toHaveBeenCalled();
      // Nothing was persisted, so there is nothing to roll back.
      expect(mockDb.deleteMcpServer).not.toHaveBeenCalled();
    });

    it('is all-or-nothing on persistence failure: rolls back the entries already written and connects nothing', () => {
      mockDb.getAllMcpServers.mockReturnValue([]);
      let call = 0;
      mockDb.addMcpServer.mockImplementation((input: NewMcpServerInput) => {
        call += 1;
        if (call === 2) throw new Error('store down');
        return server({ id: `imp-${call}`, name: input.name, type: input.type, enabled: input.enabled });
      });

      expect(() => mcp.importServers(exportedDoc())).toThrow('Failed to import MCP servers: Error: store down');
      // Entry 1 was written before entry 2 blew up — it must be rolled back.
      expect(mockDb.deleteMcpServer).toHaveBeenCalledTimes(1);
      expect(mockDb.deleteMcpServer).toHaveBeenCalledWith('imp-1');
      expect(mockMcpManager.connect).not.toHaveBeenCalled();
    });
  });

  describe('exportServersJson', () => {
    it('serializes all servers including apiKey (main-side, keys never cross IPC)', () => {
      const servers = [server(), server({ id: 'srv-2', name: 'Web', type: 'http', url: 'https://x', apiKey: 'sk-1' })];
      mockDb.getAllMcpServers.mockReturnValue(servers);

      const json = mcp.exportServersJson();

      const parsed = JSON.parse(json) as { mcpServers: Record<string, unknown> };
      expect(Object.keys(parsed.mcpServers)).toHaveLength(2);
      // The http server's apiKey is included in the export.
      expect((parsed.mcpServers.Web as Record<string, unknown>).apiKey).toBe('sk-1');
    });

    it('lets failures propagate (the IPC context is applied by wrapIpc)', () => {
      mockDb.getAllMcpServers.mockImplementation(() => {
        throw new Error('store down');
      });
      expect(() => mcp.exportServersJson()).toThrow('store down');
    });
  });
});
