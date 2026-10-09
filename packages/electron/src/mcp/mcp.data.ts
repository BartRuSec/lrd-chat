import type { McpServer, NewMcpServerInput } from '../types.js';
import { MCP_DEFAULT_TOOL_CALLS_PER_TURN } from '@lrd-chat/shared/constants';
import { readStoredMcpServers, writeStoredMcpServers } from '../settings/settings.data.js';

/**
 * Entry point — persistence for MCP server config, which lives in the
 * settings store's `mcpServers` field (`<userData>/settings.json`), NOT in
 * SQLite (the old `mcp_servers` table was dropped in migration 0007).
 * `mcp/` owns the field's semantics; the storage access is composed from
 * `settings.data.ts`'s two named `mcpServers` accessors — this module never
 * sees the raw store (and nothing outside `mcp/` should reach for that
 * field either — see `mcp/AGENTS.md` → Data & persistence).
 *
 * `normalizeMaxToolCalls`/`toStored` are internal helpers for this file's
 * own CRUD — nothing outside `mcp.data.ts` calls them, so they live here
 * directly rather than in a separate file (they are not re-exported through
 * `mcp.ts`'s logic manifest either).
 */

/** Coerces a stored/supplied limit to a valid value: integer ≥ 0, else the default. */
const normalizeMaxToolCalls = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : MCP_DEFAULT_TOOL_CALLS_PER_TURN;

/** Shapes a `NewMcpServerInput` into the full stored record (identity + timestamps caller-assigned). */
const toStored = (input: NewMcpServerInput, id: string, createdAt: number, updatedAt: number): McpServer => ({
  ...input,
  // Absent input reads back as true (allowAttachments only ever means
  // "explicitly off" when false — same rule the old config_json round-trip
  // applied).
  allowAttachments: input.allowAttachments !== false,
  maxToolCalls: normalizeMaxToolCalls(input.maxToolCalls),
  id,
  createdAt,
  updatedAt,
});

export const addMcpServer = (input: NewMcpServerInput): McpServer => {
  const now = Date.now();
  const server = toStored(input, crypto.randomUUID(), now, now);
  writeStoredMcpServers([...readStoredMcpServers(), server]);
  return server;
};

/**
 * Updates every mutable field of an MCP server (full-record replace — covers
 * type switches stdio↔http because the dialog sends the complete config).
 * API key resolution: `undefined` → keep existing, `''` → clear, non-empty →
 * set. Returns the refreshed record, or `null` for unknown ids (so the IPC
 * handler can surface a clean "not found" error).
 */
export const updateMcpServer = (id: string, input: NewMcpServerInput): McpServer | null => {
  const current = readStoredMcpServers();
  const index = current.findIndex((s) => s.id === id);
  if (index === -1) return null;
  const resolvedApiKey = input.apiKey === undefined ? current[index].apiKey : input.apiKey || undefined;
  const updated = toStored({ ...input, apiKey: resolvedApiKey }, id, current[index].createdAt, Date.now());
  // A FRESH array — never mutate the one read() handed back (it may be the
  // store's live reference).
  writeStoredMcpServers(current.map((s, i) => (i === index ? updated : s)));
  return updated;
};

export const deleteMcpServer = (id: string): void => {
  writeStoredMcpServers(readStoredMcpServers().filter((s) => s.id !== id));
};

/** Insertion order = creation order (append-only writes), matching the old `ORDER BY created_at`. */
export const getAllMcpServers = (): McpServer[] => readStoredMcpServers();

export const getMcpServer = (id: string): McpServer | null =>
  readStoredMcpServers().find((s) => s.id === id) ?? null;

export const setMcpServerEnabled = (id: string, enabled: boolean): void => {
  const current = readStoredMcpServers();
  const index = current.findIndex((s) => s.id === id);
  if (index === -1) return;
  // A FRESH array — never mutate the one read() handed back (it may be the
  // store's live reference).
  writeStoredMcpServers(current.map((s, i) => (i === index ? { ...s, enabled, updatedAt: Date.now() } : s)));
};
