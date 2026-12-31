import type { McpServer, NewMcpServerInput } from '../types.js';
import { DEFAULT_MCP_ENV_BLOCKLIST, MCP_DEFAULT_TOOL_CALLS_PER_TURN } from '@lrd-chat/shared/constants';
import { readSettings, readStoredMcpServers, writeStoredMcpServers } from '../settings/settings.data.js';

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
  // Only DISABLED tools are stored: an empty list is dropped so absent = all enabled.
  disabledTools: input.disabledTools?.length ? [...new Set(input.disabledTools)] : undefined,
  id,
  createdAt,
  updatedAt,
});

const originOf = (url: string | undefined): string | null => {
  try {
    return new URL(url ?? '').origin;
  } catch {
    return null;
  }
};

/**
 * The pin an update keeps. The form shows the stored pin and sends it back
 * (blank after "Reset pin"), so the input is authoritative — except that a
 * server which is no longer pinned, or whose URL origin changed (a different
 * host is a different trust decision), never keeps one.
 */
const carriedPin = (stored: McpServer, input: NewMcpServerInput): Pick<NewMcpServerInput, 'pinnedKeySha256'> => {
  if (input.tlsTrust !== 'pinned') return { pinnedKeySha256: undefined };
  const sameOrigin = originOf(stored.url) === originOf(input.url);
  return { pinnedKeySha256: sameOrigin ? input.pinnedKeySha256 : undefined };
};

export const addMcpServer = (input: NewMcpServerInput): McpServer => {
  const now = Date.now();
  const server = toStored(input, crypto.randomUUID(), now, now);
  writeStoredMcpServers([...readStoredMcpServers(), server]);
  return server;
};

/**
 * Updates every mutable field of an MCP server (full-record replace — covers
 * type switches stdio↔http because the dialog sends the complete config).
 * The API key is replaced like every other field (blank → cleared). Returns the refreshed record, or `null` for unknown ids (so the IPC
 * handler can surface a clean "not found" error).
 */
export const updateMcpServer = (id: string, input: NewMcpServerInput): McpServer | null => {
  const current = readStoredMcpServers();
  const index = current.findIndex((s) => s.id === id);
  if (index === -1) return null;
  const updated = toStored(
    { ...input, apiKey: input.apiKey || undefined, apiKeyExpression: input.apiKeyExpression || undefined, ...carriedPin(current[index], input) },
    id,
    current[index].createdAt,
    Date.now(),
  );
  // A FRESH array — never mutate the one read() handed back (it may be the
  // store's live reference).
  writeStoredMcpServers(current.map((s, i) => (i === index ? updated : s)));
  return updated;
};

export const deleteMcpServer = (id: string): void => {
  writeStoredMcpServers(readStoredMcpServers().filter((s) => s.id !== id));
};

/**
 * Rewrites the stored array in `orderedIds` order. The ids must be exactly the
 * stored set (no unknown, missing or duplicate ids) — a stale renderer list
 * must not silently drop or resurrect a server.
 */
export const reorderMcpServers = (orderedIds: string[]): void => {
  const current = readStoredMcpServers();
  const byId = new Map(current.map((s) => [s.id, s]));
  if (orderedIds.length !== current.length || new Set(orderedIds).size !== orderedIds.length || !orderedIds.every((id) => byId.has(id))) {
    throw new Error('ordered ids do not match the stored MCP servers');
  }
  writeStoredMcpServers(orderedIds.map((id) => byId.get(id) as McpServer));
};

/** Stored order: creation order for new servers (append-only writes), changed only by `reorderMcpServers`. */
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

/**
 * Writes (or clears) ONLY the pinned key — a targeted field update, so a
 * connect-time pin can never clobber a concurrent form save.
 */
export const setPinnedKey = (id: string, pinnedKeySha256: string | undefined): void => {
  const current = readStoredMcpServers();
  const index = current.findIndex((s) => s.id === id);
  if (index === -1) return;
  writeStoredMcpServers(current.map((s, i) => (i === index ? { ...s, pinnedKeySha256 } : s)));
};

/** Switches a server to pinned trust with no pin yet (the next successful connect pins). */
export const setTlsPinned = (id: string): void => {
  const current = readStoredMcpServers();
  const index = current.findIndex((s) => s.id === id);
  if (index === -1) return;
  writeStoredMcpServers(
    current.map((s, i) => (i === index ? { ...s, tlsTrust: 'pinned', pinnedKeySha256: undefined, updatedAt: Date.now() } : s)),
  );
};

/** The `mcpEnvBlocklist` app setting (read-only here; `settings/` owns writes). Unset → the built-in default. */
export const getMcpEnvBlocklist = (): string => readSettings().mcpEnvBlocklist ?? DEFAULT_MCP_ENV_BLOCKLIST;
