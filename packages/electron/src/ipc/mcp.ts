import { ipcMain } from 'electron';
import * as db from '../mcp/mcp.data.js';
import { mcpManager } from '../mcp/mcp.js';
import type { McpServer, McpServerStatus, NewMcpServerInput } from '../types.js';
import { validateMcpServerInput } from '@lrdchat/mcpValidation';

/** Formats a failed `validateMcpServerInput` result into one error message. */
const validationErrorMessage = (errors: Record<string, string | undefined>): string =>
  Object.values(errors).filter((v): v is string => Boolean(v)).join('; ');

export function registerMcpHandlers(): void {
  ipcMain.handle('mcp:list', (): McpServer[] => {
    try {
      return db.getAllMcpServers();
    } catch (error) {
      throw new Error(`Failed to list MCP servers: ${error}`);
    }
  });

  ipcMain.handle('mcp:add', (_event, input: NewMcpServerInput): McpServer => {
    const validation = validateMcpServerInput(input);
    if (!validation.valid) {
      throw new Error(`Invalid MCP server config: ${validationErrorMessage(validation.errors)}`);
    }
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
    const validation = validateMcpServerInput(input);
    if (!validation.valid) {
      throw new Error(`Invalid MCP server config: ${validationErrorMessage(validation.errors)}`);
    }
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
