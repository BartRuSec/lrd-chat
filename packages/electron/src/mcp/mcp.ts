import { defineEvents } from '@lrd-chat/shared/ipc';
import { validateMcpServerInput } from '@lrd-chat/shared/mcpValidation';
import { parseAllServersJson, serializeAllServersJson } from '@lrd-chat/shared/mcpConfigJson';
import type { McpServer, McpServerStatus, McpServerView, NewMcpServerInput } from '../types.js';
import {
  getAllMcpServers,
  addMcpServer,
  updateMcpServer,
  deleteMcpServer,
  getMcpServer,
  setMcpServerEnabled,
} from './mcp.data.js';
import { mcpManager } from './mcp.manager.js';
import { notifier } from '../notify/notify.js';
import { createLogger } from '../logging/logging.js';

const log = createLogger('mcp');

/**
 * Entry point — the only file outside `mcp/` anything may import for MCP
 * logic. `mcp/` bundles several genuinely distinct runtime concerns (live
 * connections, capability detection, artifacts, workspace hygiene), not one
 * primary operation with incidental helpers — see `mcp/AGENTS.md`. This
 * file's own content is the `mcp:*` IPC orchestration (`addServer`/
 * `updateServer`/`deleteServer`/`setServerEnabled`/`connectServer`/
 * `listServers`/`getServerStatuses`), moved here from
 * `ipc/` — each combines `@lrd-chat/shared/mcpValidation`'s input validation,
 * `mcp.data.ts`'s persistence, and `mcpManager`'s connect/disconnect, and
 * each keeps the exact user-facing `Failed to X: ${error}` wrapping the IPC
 * layer used to add, since `mcp.data.ts`/`mcpManager` don't throw messages
 * specific enough to show the user for every failure mode on their own.
 * Everything else below is a pass-through re-export from a private sibling.
 */

/** Formats a failed `validateMcpServerInput` result into one error message. */
const validationErrorMessage = (errors: Record<string, string | undefined>): string =>
  Object.values(errors).filter((v): v is string => Boolean(v)).join('; ');

/** Strips the API key and replaces it with a presence flag — the renderer never sees the key. */
const toServerView = (server: McpServer): McpServerView => {
  const { apiKey, ...rest } = server;
  return { ...rest, hasApiKey: Boolean(apiKey) };
};

/**
 * Top-level shape guard before the field-level `validateMcpServerInput` —
 * a non-object (null, string, number, array) would otherwise reach the
 * field validators as an unexpected shape. The IPC layer's sender-frame
 * check (F3.4) already blocks child-frame invocations, but a main-frame
 * renderer bug could still pass a malformed value.
 */
const isServerInputObject = (input: unknown): input is NewMcpServerInput =>
  typeof input === 'object' && input !== null && !Array.isArray(input);

export const listServers = (): McpServerView[] => {
  try {
    return getAllMcpServers().map(toServerView);
  } catch (error) {
    throw new Error(`Failed to list MCP servers: ${error}`);
  }
};

export const addServer = (input: NewMcpServerInput): McpServerView => {
  if (!isServerInputObject(input)) {
    throw new Error('Invalid MCP server config: input must be an object');
  }
  const validation = validateMcpServerInput(input);
  if (!validation.valid) {
    throw new Error(`Invalid MCP server config: ${validationErrorMessage(validation.errors)}`);
  }
  try {
    const server = addMcpServer(input);
    notifier.notifyChanged('mcp');
    if (server.enabled) {
      // Fire-and-forget — a failing server must not block the Add dialog;
      // the resulting status is surfaced via `mcp:status`.
      mcpManager.connect(server).catch((error: unknown) => {
        log.error('Failed to connect MCP server:', error);
      });
    }
    return toServerView(server);
  } catch (error) {
    throw new Error(`Failed to add MCP server: ${error}`);
  }
};

export const updateServer = async (id: string, input: NewMcpServerInput): Promise<McpServerView> => {
  if (!isServerInputObject(input)) {
    throw new Error('Invalid MCP server config: input must be an object');
  }
  const validation = validateMcpServerInput(input);
  if (!validation.valid) {
    throw new Error(`Invalid MCP server config: ${validationErrorMessage(validation.errors)}`);
  }
  try {
    const updated = updateMcpServer(id, input);
    if (!updated) throw new Error(`MCP server not found: ${id}`);
    notifier.notifyChanged('mcp');
    // Drop any live connection so the new config (incl. a type switch) is
    // what gets used; then reconnect if enabled — fire-and-forget, exactly
    // like `addServer`; the resulting status is surfaced via `mcp:status`.
    await mcpManager.disconnect(id).catch(() => {
      // Ignore — the server may not be connected.
    });
    if (updated.enabled) {
      mcpManager.connect(updated).catch((error: unknown) => {
        log.error('Failed to connect MCP server:', error);
      });
    }
    return toServerView(updated);
  } catch (error) {
    throw new Error(`Failed to update MCP server: ${error}`);
  }
};

export const deleteServer = async (id: string): Promise<void> => {
  try {
    // `remove` (not just `disconnect`) — a deleted server must not keep a
    // stale status/summary in the manager.
    await mcpManager.remove(id).catch(() => {
      // Ignore — the server may not be connected.
    });
    deleteMcpServer(id);
    notifier.notifyChanged('mcp');
  } catch (error) {
    throw new Error(`Failed to delete MCP server: ${error}`);
  }
};

export const setServerEnabled = async (id: string, enabled: boolean): Promise<void> => {
  try {
    const server = getMcpServer(id);
    if (!server) throw new Error(`MCP server not found: ${id}`);
    setMcpServerEnabled(id, enabled);
    notifier.notifyChanged('mcp');
    if (enabled) {
      const updated = { ...server, enabled: true };
      mcpManager.connect(updated).catch((error: unknown) => {
        log.error('Failed to connect MCP server:', error);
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

/**
 * Resolves a name that already exists (in `taken`) to the next free
 * `"name"`, `"name (2)"`, `"name (3)"`, ... — the same deterministic suffix
 * rule `serializeAllServersJson` applies when exporting.
 */
const uniqueServerName = (name: string, taken: Set<string>): string => {
  if (!taken.has(name)) return name;
  let count = 2;
  while (taken.has(`${name} (${count})`)) count += 1;
  return `${name} (${count})`;
};

/**
 * Imports servers from an exported JSON document (the file the GUI's Export
 * button produces — `serializeAllServersJson`'s shape — or a compatible
 * `claude_desktop_config.json`). Imported servers come in ENABLED and each
 * gets a fire-and-forget connect, exactly like `addServer` — a failing
 * server must not block the import; its status is surfaced via `mcp:status`.
 *
 * All-or-nothing: the whole document is parsed and validated BEFORE anything
 * is persisted, so a bad entry in entry 4 of 5 imports nothing; and if
 * persistence itself fails mid-way, every entry already written by this
 * import is rolled back — again nothing imports, and no connects start
 * (they only start after the WHOLE document is persisted). Name collisions
 * (existing servers AND within the document — JSON keys are unique, so only
 * the former applies) get deterministic suffixes (`"name (2)"`, ...).
 * `enabled` is never read from the document (portable config never toggles
 * connection state — the parser's invariant).
 */
export const importServers = (contents: string): McpServerView[] => {
  const parsed = parseAllServersJson(contents);
  if (!parsed.ok) {
    throw new Error(`Failed to import MCP servers: ${parsed.error}`);
  }
  const taken = new Set(getAllMcpServers().map((s) => s.name));
  const inputs: NewMcpServerInput[] = [];
  for (const config of parsed.servers) {
    const name = uniqueServerName(config.name ?? 'Imported server', taken);
    taken.add(name);
    const input: NewMcpServerInput = {
      name,
      type: config.type,
      command: config.command,
      args: config.args,
      url: config.url,
      headers: config.headers,
      env: config.env,
      apiKey: config.apiKey,
      enabled: true,
      allowAttachments: config.allowAttachments,
      maxToolCalls: config.maxToolCalls,
      timeout: config.timeout,
    };
    const validation = validateMcpServerInput(input);
    if (!validation.valid) {
      throw new Error(`Failed to import MCP servers: '${name}': ${validationErrorMessage(validation.errors)}`);
    }
    inputs.push(input);
  }
  const imported: McpServer[] = [];
  try {
    for (const input of inputs) {
      imported.push(addMcpServer(input));
    }
    notifier.notifyChanged('mcp');
    for (const server of imported) {
      mcpManager.connect(server).catch((error: unknown) => {
        log.error('Failed to connect MCP server:', error);
      });
    }
    return imported.map(toServerView);
  } catch (error) {
    // All-or-nothing: roll back every entry this import already persisted,
    // so a persistence failure mid-way imports nothing (and connects
    // nothing — the connects above only start once the WHOLE document is
    // persisted).
    for (const server of imported) {
      try {
        deleteMcpServer(server.id);
      } catch {
        // Best effort — the store is already failing; the error below is
        // what the user sees.
      }
    }
    throw new Error(`Failed to import MCP servers: ${error}`);
  }
};

/** Serializes all servers (including API keys) for export — runs in the main process so the renderer never holds the keys. */
export const exportServersJson = (): string => {
  try {
    return serializeAllServersJson(getAllMcpServers());
  } catch (error) {
    throw new Error(`Failed to export MCP servers: ${error}`);
  }
};

export const MCP_EVENTS = defineEvents([
  { channel: 'mcp:list', handler: listServers },
  { channel: 'mcp:add', handler: addServer },
  { channel: 'mcp:import', handler: importServers },
  { channel: 'mcp:update', handler: updateServer },
  { channel: 'mcp:delete', handler: deleteServer },
  { channel: 'mcp:setEnabled', handler: setServerEnabled },
  { channel: 'mcp:status', handler: getServerStatuses },
  { channel: 'mcp:connect', handler: connectServer },
  { channel: 'mcp:export', handler: exportServersJson },
]);

export { mcpManager } from './mcp.manager.js';
export { detectTools, selectHandler } from './mcp.capabilities.js';
export { resolveAttachmentPath, sweepWorkspace, sweepStaleWorkspaces } from './mcp.workspace.js';
export { outputCandidates, snapshotCandidates, detectProducedArtifacts } from './mcp.artifacts.js';
