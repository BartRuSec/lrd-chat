import { Client } from '@modelcontextprotocol/sdk/client';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { MCP_CONNECT_TIMEOUT, MCP_TOOL_CALL_TIMEOUT, MCP_DEFAULT_TOOL_CALLS_PER_TURN } from '@lrd-chat/shared/constants';
import type { LlmTool, McpServer, McpServerStatus } from '../types.js';
import { parseCommandLine } from '@lrd-chat/shared/commandLine';
import { getAugmentedPath } from './mcp.shell.js';
import { describeMcpConnectError, withTimeout, formatToolResult } from './mcp.manager.internals.js';
import { notifyChanged } from '../ipc/ipc.notify.js';

/**
 * The resolved value of a `callTool` that the caller's `signal` aborted — a
 * recognisable marker so callers can tell an aborted call apart from a real
 * (or error) tool result. `callTool` RESOLVES with it rather than throwing,
 * so the agentic loop's Stop path can drop it quietly: an abort must never
 * surface as an error toast.
 */
export const MCP_TOOL_CALL_ABORTED = '[Tool call aborted]';

/** Routing info for a qualified tool name. */
export interface ToolRoute {
  serverId: string;
  /** The raw tool name on the server (used for routing the call). */
  originalName: string;
  /** Display name of the owning MCP server (shown in the GUI chips). */
  name: string;
}

interface McpServerEntry {
  config: McpServer;
  client: Client | null;
  status: McpServerStatus;
}

/** Lowercases a server name and replaces non-alphanumerics with `_`. */
const sanitizeServerName = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '_');

/**
 * The stdio dialog stores the full command line in `command`; split it into
 * executable + args when it contains whitespace. An explicit `args` list
 * takes precedence over re-parsing.
 */
const buildStdioTransportConfig = (config: McpServer): { command: string; args: string[] } => {
  const command = config.command ?? '';
  const tokens = parseCommandLine(command);
  const executable = tokens.length > 0 ? tokens[0] : command;
  // An explicit `args` list always wins over the parsed tail of the command.
  if (config.args && config.args.length > 0) return { command: executable, args: config.args };
  if (tokens.length > 1) return { command: tokens[0], args: tokens.slice(1) };
  return { command, args: [] };
};

/**
 * Builds the spawn environment for stdio transports: a copy of the process
 * env with `PATH` replaced by the augmented user PATH (login-shell probe +
 * static fallbacks), so bare commands (e.g. `mcp-wrapper`) resolve exactly
 * as they do in the user's login shell. The server's own `config.env` is
 * then overlaid — server values **win**, including a custom `PATH`. The SDK
 * types `env` as `Record<string, string>`, so undefined values are dropped.
 */
const buildStdioEnv = async (config: McpServer): Promise<Record<string, string>> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  env.PATH = await getAugmentedPath();
  for (const [key, value] of Object.entries(config.env ?? {})) env[key] = value;
  return env;
};

/**
 * Builds the request headers for http transports: the server's custom
 * `headers` plus, when set, `Authorization: Bearer <apiKey>` — the API key
 * wins over any legacy custom `Authorization` header.
 */
const buildHttpHeaders = (config: McpServer): Record<string, string> => {
  const headers: Record<string, string> = {
    ...(config.headers ?? {}),
    ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
  };
  return headers;
};

/**
 * Owns all MCP SDK interaction: spawning stdio servers, connecting to HTTP
 * servers, listing tools and calling them. The singleton `mcpManager` is
 * shared by the `mcp:*` IPC handlers and the agentic loop in `ai/ai.ts`.
 */
export class McpManager {
  private servers: Map<string, McpServerEntry> = new Map();

  /**
   * Every status transition pushes a `data:changed` broadcast (domain
   * `mcp`) — the renderer's mcpServers read-cache re-reads instead of
   * polling, so a background transition (a connect that settles long after
   * its invoke returned) must reach it.
   */
  private setStatus(entry: McpServerEntry, status: McpServerStatus): void {
    entry.status = status;
    notifyChanged('mcp');
  }

  /**
   * Connects (or reconnects) a single MCP server. Never throws — failures
   * are reflected in the returned `status` (`status === 'error'`).
   */
  async connect(config: McpServer): Promise<McpServerStatus> {
    const entry: McpServerEntry = this.servers.get(config.id) ?? {
      config,
      client: null,
      status: { serverId: config.id, status: 'disconnected' },
    };
    entry.config = config;
    this.setStatus(entry, { serverId: config.id, status: 'connecting' });
    this.servers.set(config.id, entry);

    const client = new Client({ name: 'lrd-chat', version: '1.0.0' });
    // A transport that dies mid-session (e.g. a stdio process crash) marks
    // the entry as error so the tool bundle excludes it.
    client.onclose = () => {
      if (this.servers.get(config.id) === entry && entry.client === client) {
        this.setStatus(entry, { serverId: config.id, status: 'error', error: 'MCP server connection closed' });
      }
    };
    client.onerror = (error: Error) => {
      if (this.servers.get(config.id) === entry && entry.client === client) {
        this.setStatus(entry, { serverId: config.id, status: 'error', error: error.message });
      }
    };

    try {
      const listed = await withTimeout(
        (async () => {
          const transport =
            config.type === 'stdio'
              ? new StdioClientTransport({
                  ...buildStdioTransportConfig(config),
                  env: await buildStdioEnv(config),
                })
              : new StreamableHTTPClientTransport(new URL(config.url ?? ''), {
                  requestInit: { headers: buildHttpHeaders(config) },
                });
          await client.connect(transport);
          return client.listTools();
        })(),
        config.timeout ?? MCP_CONNECT_TIMEOUT,
        `MCP server "${config.name}" connection`,
      );
      entry.client = client;
      this.setStatus(entry, {
        serverId: config.id,
        status: 'connected',
        tools: listed.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema as Record<string, unknown>,
        })),
      });
    } catch (error) {
      entry.client = null;
      try {
        await client.close();
      } catch {
        // Best effort — the client/transport may already be closed.
      }
      this.setStatus(entry, {
        serverId: config.id,
        status: 'error',
        error: describeMcpConnectError(error, config),
      });
    }
    return entry.status;
  }

  /** Disconnects a single server (no-op for unknown ids). */
  async disconnect(serverId: string): Promise<void> {
    const entry = this.servers.get(serverId);
    if (!entry) return;
    if (entry.client) {
      try {
        await entry.client.close();
      } catch {
        // Already closed.
      }
    }
    entry.client = null;
    this.setStatus(entry, { serverId, status: 'disconnected' });
  }

  /** Disconnects every known server. */
  async disconnectAll(): Promise<void> {
    const ids = [...this.servers.keys()];
    for (const id of ids) {
      await this.disconnect(id);
    }
  }

  /**
   * Builds the OpenAI-shaped `tools` array for the request body plus the
   * routing map (qualified name → owning server). Only connected, enabled
   * servers are included. Tool names are qualified as
   * `sanitizedServerName__toolName` for uniqueness.
   */
  getLlmToolsBundle(): { tools: LlmTool[]; toolToServer: Map<string, ToolRoute> } {
    const eligible = [...this.servers.values()].filter(
      (entry) => entry.config.enabled && entry.status.status === 'connected',
    );

    // Two servers can sanitize to the same qualifier (e.g. "My Server" and
    // "my_server") — count first so EVERY member of a colliding group gets a
    // stable, id-derived suffix (not just the second one seen), keeping the
    // qualifier independent of connection order. See `resolveQualifiedName`
    // below for why order-dependence is exactly what to avoid here.
    const qualifierCounts = new Map<string, number>();
    for (const entry of eligible) {
      const base = sanitizeServerName(entry.config.name);
      qualifierCounts.set(base, (qualifierCounts.get(base) ?? 0) + 1);
    }
    const qualifierFor = (entry: McpServerEntry): string => {
      const base = sanitizeServerName(entry.config.name);
      if ((qualifierCounts.get(base) ?? 0) <= 1) return base;
      return `${base}_${entry.config.id.replace(/-/g, '').slice(0, 6)}`;
    };

    const tools: LlmTool[] = [];
    const toolToServer = new Map<string, ToolRoute>();
    for (const entry of eligible) {
      const qualifier = qualifierFor(entry);
      for (const tool of entry.status.tools ?? []) {
        const qualified = `${qualifier}__${tool.name}`;
        tools.push({
          type: 'function',
          function: {
            name: qualified,
            description: tool.description,
            parameters: tool.inputSchema,
          },
        });
        toolToServer.set(qualified, {
          serverId: entry.config.id,
          originalName: tool.name,
          name: entry.config.name,
        });
      }
    }
    return { tools, toolToServer };
  }

  /**
   * Per-turn tool-call limit of every exposed server — exactly the set
   * `getLlmToolsBundle` contributes (connected + enabled + ≥1 exposed tool),
   * keyed by server id. A no-tools server is excluded so its limit (even 0)
   * can never inflate the derived round budget or lift the cap entirely.
   * 0 = unlimited; absent/invalid config → the default of 8.
   */
  getToolCallLimits(): Map<string, number> {
    // Same 3-line guard as the DB writer (kept local on purpose — the
    // manager imports only types + constants).
    const normalize = (value: unknown): number =>
      typeof value === 'number' && Number.isInteger(value) && value >= 0
        ? value
        : MCP_DEFAULT_TOOL_CALLS_PER_TURN;
    const limits = new Map<string, number>();
    for (const entry of this.servers.values()) {
      if (!entry.config.enabled || entry.status.status !== 'connected') continue;
      if ((entry.status.tools ?? []).length === 0) continue; // same set rule as getLlmToolsBundle
      limits.set(entry.config.id, normalize(entry.config.maxToolCalls));
    }
    return limits;
  }

  /**
   * Calls a tool by its qualified name. Throws for unknown tools or when
   * the owning server is no longer connected. Resolves with the formatted
   * (capped) result string.
   *
   * An optional caller `signal` (the agentic loop's turn-abort signal) is
   * threaded into the SDK request options, so an abort cancels the
   * underlying MCP request itself — the call then settles with the
   * `MCP_TOOL_CALL_ABORTED` marker instead of throwing (the loop drops it
   * quietly; an abort never surfaces as an error toast). The
   * `MCP_TOOL_CALL_TIMEOUT` timer stays a second, independent abort source:
   * signal-less calls still die on it, and the timer must not replace the
   * signal.
   */
  async callTool(
    qualifiedName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string> {
    const { toolToServer } = this.getLlmToolsBundle();
    const route = toolToServer.get(qualifiedName);
    if (!route) throw new Error(`Unknown MCP tool: ${qualifiedName}`);
    const client = this.servers.get(route.serverId)?.client ?? null;
    if (!client) throw new Error(`MCP server for tool "${qualifiedName}" is not connected`);
    // Already aborted before the round trip — settle quietly, no SDK call.
    if (signal?.aborted) return MCP_TOOL_CALL_ABORTED;
    // The SDK 1.30 `callTool` return is a union (standard `content` array vs
    // a legacy `toolResult` shape) with index signatures that defeat `in`
    // narrowing — normalize it to the fields we care about.
    try {
      const result = (await withTimeout(
        // The signal goes into the SDK request options (third arg — the
        // second is the optional result schema, left `undefined`), so the
        // SDK cancels the underlying request on abort (sends a cancellation
        // notification, rejects). The `withTimeout` timer below remains the
        // second, independent abort source for signal-less calls.
        client.callTool(
          { name: route.originalName, arguments: args },
          undefined,
          signal ? { signal } : undefined,
        ),
        MCP_TOOL_CALL_TIMEOUT,
        `MCP tool call "${qualifiedName}"`,
      )) as unknown as {
        content?: Array<{ type: string; text?: string }>;
        toolResult?: unknown;
        isError?: boolean;
      };
      // The result raced the abort — same quiet settlement as a rejection.
      if (signal?.aborted) return MCP_TOOL_CALL_ABORTED;
      if (Array.isArray(result.content)) {
        return formatToolResult({ content: result.content, isError: result.isError });
      }
      // Legacy compatibility shape (SDK `CompatibilityCallToolResult`) — no
      // `content` array; serialize the raw `toolResult` value instead.
      const value = result.toolResult;
      const text =
        value === undefined
          ? ''
          : typeof value === 'string'
            ? value
            : typeof value === 'object'
              ? JSON.stringify(value)
              : String(value);
      return formatToolResult({
        content: text ? [{ type: 'text', text }] : [],
        isError: result.isError,
      });
    } catch (error) {
      // Aborted, not timed out or failed — settle as the recognisable
      // marker instead of throwing.
      if (signal?.aborted) return MCP_TOOL_CALL_ABORTED;
      throw error;
    }
  }

  /** Statuses of every server known to the manager. */
  getStatuses(): McpServerStatus[] {
    return [...this.servers.values()].map((entry) => entry.status);
  }

  /** Id, display name and enabled flag of every known server. */
  getServerSummaries(): Array<{
    id: string;
    name: string;
    enabled: boolean;
    allowAttachments: boolean;
  }> {
    return [...this.servers.values()].map((entry) => ({
      id: entry.config.id,
      name: entry.config.name,
      enabled: entry.config.enabled,
      allowAttachments: entry.config.allowAttachments !== false,
    }));
  }

  /**
   * Maps `{serverId, toolName}` to the qualified name `callTool` expects.
   *
   * Resolved per call rather than cached: `sanitizeServerName` derives the
   * qualifier from the *mutable* display name, so a stored qualified name
   * would silently stop resolving the moment a server is renamed.
   */
  resolveQualifiedName(serverId: string, toolName: string): string | null {
    const { toolToServer } = this.getLlmToolsBundle();
    for (const [qualified, route] of toolToServer) {
      if (route.serverId === serverId && route.originalName === toolName) return qualified;
    }
    return null;
  }

  /** Display names of connected, enabled servers. */
  getConnectedServerNames(): string[] {
    return [...this.servers.values()]
      .filter((entry) => entry.config.enabled && entry.status.status === 'connected')
      .map((entry) => entry.config.name);
  }
}

/** Single shared instance — the sole owner of MCP server state. */
export const mcpManager = new McpManager();
