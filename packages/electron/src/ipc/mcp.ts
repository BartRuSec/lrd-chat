import { ipcMain } from 'electron';
import * as db from '../db/db.js';
import { mcpManager } from '../mcp/manager.js';
import type { McpServer, McpServerStatus, NewMcpServerInput } from '../types.js';

export function registerMcpHandlers(): void {
  ipcMain.handle('mcp:list', (): McpServer[] => {
    try {
      return db.getAllMcpServers();
    } catch (error) {
      throw new Error(`Failed to list MCP servers: ${error}`);
    }
  });

  ipcMain.handle('mcp:add', (_event, input: NewMcpServerInput): McpServer => {
    try {
      const server = db.addMcpServer(input);
      if (server.enabled) {
        // Fire-and-forget — a failing server must not block the Add dialog;
        // the resulting status is surfaced via `mcp:status`.
        mcpManager.connect(server).catch((error: unknown) => {
          console.error('Failed to connect MCP server:', error);
        });
      }
      return server;
    } catch (error) {
      throw new Error(`Failed to add MCP server: ${error}`);
    }
  });

  ipcMain.handle('mcp:update', async (_event, id: string, input: NewMcpServerInput): Promise<McpServer> => {
    try {
      const updated = db.updateMcpServer(id, input);
      if (!updated) throw new Error(`MCP server not found: ${id}`);
      // Drop any live connection so the new config (incl. a type switch)
      // is what gets used; then reconnect if enabled — fire-and-forget,
      // exactly like `mcp:add`; the resulting status is surfaced via
      // `mcp:status`.
      await mcpManager.disconnect(id).catch(() => {
        // Ignore — the server may not be connected.
      });
      if (updated.enabled) {
        mcpManager.connect(updated).catch((error: unknown) => {
          console.error('Failed to connect MCP server:', error);
        });
      }
      return updated;
    } catch (error) {
      throw new Error(`Failed to update MCP server: ${error}`);
    }
  });

  ipcMain.handle('mcp:delete', async (_event, id: string): Promise<void> => {
    try {
      await mcpManager.disconnect(id).catch(() => {
        // Ignore — the server may not be connected.
      });
      db.deleteMcpServer(id);
    } catch (error) {
      throw new Error(`Failed to delete MCP server: ${error}`);
    }
  });

  ipcMain.handle('mcp:setEnabled', async (_event, id: string, enabled: boolean): Promise<void> => {
    try {
      const server = db.getMcpServer(id);
      if (!server) throw new Error(`MCP server not found: ${id}`);
      db.setMcpServerEnabled(id, enabled);
      if (enabled) {
        const updated = { ...server, enabled: true };
        mcpManager.connect(updated).catch((error: unknown) => {
          console.error('Failed to connect MCP server:', error);
        });
      } else {
        await mcpManager.disconnect(id).catch(() => {
          // Ignore — the server may not be connected.
        });
      }
    } catch (error) {
      throw new Error(`Failed to set MCP server enabled: ${error}`);
    }
  });

  /**
   * Whether this server's tools may be used on attached files. Separate from
   * `mcp:setEnabled` because it changes routing only — the connection is
   * untouched, so flipping it must not cause a reconnect. The manager's cached
   * config is refreshed in place so the next `files:prepare` sees it.
   */
  ipcMain.handle('mcp:setAllowAttachments', (_event, id: string, allow: boolean): void => {
    try {
      const server = db.getMcpServer(id);
      if (!server) throw new Error(`MCP server not found: ${id}`);
      db.setMcpServerAllowAttachments(id, allow);
      mcpManager.setAllowAttachments(id, allow);
    } catch (error) {
      throw new Error(`Failed to set MCP attachment access: ${error}`);
    }
  });

  ipcMain.handle('mcp:status', (): McpServerStatus[] => {
    try {
      return mcpManager.getStatuses();
    } catch (error) {
      throw new Error(`Failed to get MCP server statuses: ${error}`);
    }
  });

  ipcMain.handle('mcp:connect', async (_event, id: string): Promise<McpServerStatus> => {
    try {
      const server = db.getMcpServer(id);
      if (!server) throw new Error(`MCP server not found: ${id}`);
      return await mcpManager.connect(server);
    } catch (error) {
      throw new Error(`Failed to connect MCP server: ${error}`);
    }
  });

  ipcMain.handle('mcp:disconnect', async (_event, id: string): Promise<void> => {
    try {
      await mcpManager.disconnect(id);
    } catch (error) {
      throw new Error(`Failed to disconnect MCP server: ${error}`);
    }
  });
}
