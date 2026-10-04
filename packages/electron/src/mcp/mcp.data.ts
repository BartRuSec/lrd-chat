import { getDb } from '../db/db.js';
import type { McpServer, NewMcpServerInput } from '../types.js';
import { MCP_DEFAULT_TOOL_CALLS_PER_TURN } from '@lrdchat/constants';
import { serializeMcpServerConfig, type ParsedMcpServerConfig } from '@lrdchat/mcpConfigJson';
import type { McpServerRow } from './mcp.types.js';

/**
 * Entry point — persistence for the `mcp_servers` table. The only file
 * outside this module anyone (including `classification/`'s documented
 * exception elsewhere in the app) may import for MCP persistence.
 *
 * `normalizeMaxToolCalls`/`buildConfigJson` are internal serialization
 * helpers for this file's own CRUD — nothing outside `mcp.data.ts` calls
 * them, so they live here directly rather than in a separate file (they are
 * not re-exported through `mcp.ts`'s logic manifest either).
 */

/** Parses `mcp_servers.config_json` — trusted (this app always wrote it via `serializeMcpServerConfig`); falls back to an empty body if it's ever corrupt. */
const parseConfigJson = (raw: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // fall through
  }
  return {};
};

const rowToMcpServer = (row: McpServerRow): McpServer => {
  const body = parseConfigJson(row.config_json);
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    command: typeof body.command === 'string' ? body.command : undefined,
    args: Array.isArray(body.args) ? (body.args as string[]) : undefined,
    url: typeof body.url === 'string' ? body.url : undefined,
    headers:
      body.headers && typeof body.headers === 'object' && !Array.isArray(body.headers)
        ? (body.headers as Record<string, string>)
        : undefined,
    env:
      body.env && typeof body.env === 'object' && !Array.isArray(body.env)
        ? (body.env as Record<string, string>)
        : undefined,
    apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
    enabled: row.enabled === 1,
    // Pre-v7 rows/inputs read back as true (allowAttachments only ever
    // serialized when explicitly false — see serializeMcpServerConfig).
    allowAttachments: body.allowAttachments !== false,
    maxToolCalls: typeof body.maxToolCalls === 'number' ? body.maxToolCalls : MCP_DEFAULT_TOOL_CALLS_PER_TURN,
    timeout: typeof body.timeout === 'number' ? body.timeout : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

/** Coerces a stored/supplied limit to a valid value: integer ≥ 0, else the default. */
const normalizeMaxToolCalls = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : MCP_DEFAULT_TOOL_CALLS_PER_TURN;

/** Builds the `mcp_servers.config_json` value — the connection body only (name/type/enabled are separate columns). */
const buildConfigJson = (input: NewMcpServerInput): string => {
  const config: ParsedMcpServerConfig = {
    type: input.type,
    command: input.command,
    args: input.args,
    url: input.url,
    headers: input.headers,
    env: input.env,
    apiKey: input.apiKey,
    allowAttachments: input.allowAttachments,
    maxToolCalls: normalizeMaxToolCalls(input.maxToolCalls),
    timeout: input.timeout,
  };
  return JSON.stringify(serializeMcpServerConfig(config));
};

export const addMcpServer = (input: NewMcpServerInput): McpServer => {
  const now = Date.now();
  const id = crypto.randomUUID();
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO mcp_servers (id, name, type, enabled, config_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(id, input.name, input.type, input.enabled ? 1 : 0, buildConfigJson(input), now, now);
  // `maxToolCalls` AFTER `...input` — otherwise the spread re-echoes the
  // input's (possibly absent) value instead of the normalized stored one.
  return {
    ...input,
    allowAttachments: input.allowAttachments !== false,
    maxToolCalls: normalizeMaxToolCalls(input.maxToolCalls),
    id,
    createdAt: now,
    updatedAt: now,
  };
};

/**
 * Updates every mutable field of an MCP server (full-row UPDATE — covers
 * type switches stdio↔http because the dialog sends the complete config).
 * Returns the refreshed record, or `null` for unknown ids (so the IPC
 * handler can surface a clean "not found" error).
 */
export const updateMcpServer = (id: string, input: NewMcpServerInput): McpServer | null => {
  const now = Date.now();
  const db = getDb();
  const stmt = db.prepare(`
    UPDATE mcp_servers
    SET name = ?, type = ?, enabled = ?, config_json = ?, updated_at = ?
    WHERE id = ?
  `);
  stmt.run(input.name, input.type, input.enabled ? 1 : 0, buildConfigJson(input), now, id);
  return getMcpServer(id);
};

export const deleteMcpServer = (id: string): void => {
  const db = getDb();
  db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
};

export const getAllMcpServers = (): McpServer[] => {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM mcp_servers ORDER BY created_at ASC, rowid ASC');
  return (stmt.all() as McpServerRow[]).map(rowToMcpServer);
};

export const getMcpServer = (id: string): McpServer | null => {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM mcp_servers WHERE id = ?');
  const row = stmt.get(id) as McpServerRow | undefined;
  return row ? rowToMcpServer(row) : null;
};

export const setMcpServerEnabled = (id: string, enabled: boolean): void => {
  const db = getDb();
  const stmt = db.prepare('UPDATE mcp_servers SET enabled = ?, updated_at = ? WHERE id = ?');
  stmt.run(enabled ? 1 : 0, Date.now(), id);
};
