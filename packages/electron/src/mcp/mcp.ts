import { validateMcpServerInput } from '@lrdchat/mcpValidation';
import type { McpServer, McpServerStatus, NewMcpServerInput } from '../types.js';
import {
  getAllMcpServers,
  addMcpServer,
  updateMcpServer,
  deleteMcpServer,
  getMcpServer,
  setMcpServerEnabled,
} from './mcp.data.js';
import { mcpManager } from './mcp.manager.js';

/**
 * Entry point — the only file outside `mcp/` anything may import for MCP
 * logic. `mcp/` bundles several genuinely distinct runtime concerns (live
 * connections, capability detection, artifacts, workspace hygiene), not one
 * primary operation with incidental helpers — see `mcp/AGENTS.md`. This
 * file's own content is the `mcp:*` IPC orchestration (`addServer`/
 * `updateServer`/`deleteServer`/`setServerEnabled`/`connectServer`/
 * `disconnectServer`/`listServers`/`getServerStatuses`), moved here from
 * `ipc/` — each combines `@lrdchat/mcpValidation`'s input validation,
 * `mcp.data.ts`'s persistence, and `mcpManager`'s connect/disconnect, and
 * each keeps the exact user-facing `Failed to X: ${error}` wrapping the IPC
 * layer used to add, since `mcp.data.ts`/`mcpManager` don't throw messages
 * specific enough to show the user for every failure mode on their own.
 * Everything else below is a pass-through re-export from a private sibling.
 */

/** Formats a failed `validateMcpServerInput` result into one error message. */
const validationErrorMessage = (errors: Record<string, string | undefined>): string =>
  Object.values(errors).filter((v): v is string => Boolean(v)).join('; ');

export const listServers = (): McpServer[] => {
  try {
    return getAllMcpServers();
  } catch (error) {
    throw new Error(`Failed to list MCP servers: ${error}`);
  }
};

export const addServer = (input: NewMcpServerInput): McpServer => {
  const validation = validateMcpServerInput(input);
  if (!validation.valid) {
    throw new Error(`Invalid MCP server config: ${validationErrorMessage(validation.errors)}`);
  }
  try {
    const server = addMcpServer(input);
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
};

export const updateServer = async (id: string, input: NewMcpServerInput): Promise<McpServer> => {
  const validation = validateMcpServerInput(input);
  if (!validation.valid) {
    throw new Error(`Invalid MCP server config: ${validationErrorMessage(validation.errors)}`);
  }
  try {
    const updated = updateMcpServer(id, input);
    if (!updated) throw new Error(`MCP server not found: ${id}`);
    // Drop any live connection so the new config (incl. a type switch) is
    // what gets used; then reconnect if enabled — fire-and-forget, exactly
    // like `addServer`; the resulting status is surfaced via `mcp:status`.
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
};

export const deleteServer = async (id: string): Promise<void> => {
  try {
    await mcpManager.disconnect(id).catch(() => {
      // Ignore — the server may not be connected.
    });
    deleteMcpServer(id);
  } catch (error) {
    throw new Error(`Failed to delete MCP server: ${error}`);
  }
};

export const setServerEnabled = async (id: string, enabled: boolean): Promise<void> => {
  try {
    const server = getMcpServer(id);
    if (!server) throw new Error(`MCP server not found: ${id}`);
    setMcpServerEnabled(id, enabled);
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
};

export const getServerStatuses = (): McpServerStatus[] => {
  try {
    return mcpManager.getStatuses();
  } catch (error) {
    throw new Error(`Failed to get MCP server statuses: ${error}`);
  }
};

export const connectServer = async (id: string): Promise<McpServerStatus> => {
  try {
    const server = getMcpServer(id);
    if (!server) throw new Error(`MCP server not found: ${id}`);
    return await mcpManager.connect(server);
  } catch (error) {
    throw new Error(`Failed to connect MCP server: ${error}`);
  }
};

export const disconnectServer = async (id: string): Promise<void> => {
  try {
    await mcpManager.disconnect(id);
  } catch (error) {
    throw new Error(`Failed to disconnect MCP server: ${error}`);
  }
};

export const MCP_EVENTS = [
  { channel: 'mcp:list', handler: listServers },
  { channel: 'mcp:add', handler: addServer },
  { channel: 'mcp:update', handler: updateServer },
  { channel: 'mcp:delete', handler: deleteServer },
  { channel: 'mcp:setEnabled', handler: setServerEnabled },
  { channel: 'mcp:status', handler: getServerStatuses },
  { channel: 'mcp:connect', handler: connectServer },
  { channel: 'mcp:disconnect', handler: disconnectServer },
] as const;

export { mcpManager } from './mcp.manager.js';
export { detectTools, selectHandler } from './mcp.capabilities.js';
export { resolveAttachmentPath, sweepWorkspace, sweepStaleWorkspaces } from './mcp.workspace.js';
export { outputCandidates, snapshotCandidates, detectProducedArtifacts } from './mcp.artifacts.js';
