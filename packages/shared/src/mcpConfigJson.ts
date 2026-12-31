import { MCP_DEFAULT_TOOL_CALLS_PER_TURN } from './constants.js';
import { parseExpression } from './secretExpression.js';

export type McpTransportType = 'stdio' | 'http';

/**
 * The portable subset of an MCP server's config — parsed from pasted JSON,
 * serialized for the dialog's JSON view, for "export all", and (via
 * `packages/electron/src/db/db.ts`) for the DB's own `config_json` column.
 *
 * `enabled` is deliberately excluded: connection state is store-owned, and
 * pasted/imported/stored JSON must never be able to toggle it.
 */
export interface ParsedMcpServerConfig {
  /** Only set when parsed from a name-keyed shape (`{mcpServers: {name: {...}}}` or a bare `{name: {...}}`). */
  name?: string;
  type: McpTransportType;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  apiKey?: string;
  /** http: `${env:NAME}` / `${file:path}` — a separate field, never inferred from `apiKey`. */
  apiKeyExpression?: string;
  allowAttachments?: boolean;
  maxToolCalls?: number;
  /** Connection timeout override, in milliseconds. Undefined → the global `MCP_CONNECT_TIMEOUT` default. */
  timeout?: number;
  /** http: certificate trust mode. Absent → `'system'`. */
  tlsTrust?: 'system' | 'pinned';
  /** http, only meaningful with `tlsTrust: 'pinned'`: SHA-256 hex of the server's public key. */
  pinnedKeySha256?: string;
  /** Names of tools switched off for this server. Absent → all tools enabled. */
  disabledTools?: string[];
}

export type McpConfigParseResult =
  | { ok: true; value: ParsedMcpServerConfig }
  | { ok: false; error: string };

type JsonObject = Record<string, unknown>;

const isPlainObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === 'string');

const isStringRecord = (value: unknown): value is Record<string, string> =>
  isPlainObject(value) && Object.values(value).every((v) => typeof v === 'string');

/** A server body has a `command`, `url`, or explicit `type` key — distinguishes it from a bare name-keyed wrapper object. */
const looksLikeServerBody = (value: unknown): value is JsonObject =>
  isPlainObject(value) && ('command' in value || 'url' in value || 'type' in value);

const err = (error: string): McpConfigParseResult => ({ ok: false, error });

/**
 * Parses ONE server's config from JSON text. Accepts:
 *  (a) a bare per-server object: `{ command, args, env }` or `{ url, headers, apiKey, ... }`
 *  (b) a wrapped `{ "mcpServers": { "<name>": {...} } }` object with EXACTLY one key
 *  (c) a bare name-keyed shorthand `{ "<name>": { command/url/type: ... } }` — the
 *      shape tools often show as a single entry, without the outer `mcpServers` wrapper
 * Never throws.
 */
export const parseMcpServerConfigJson = (raw: string): McpConfigParseResult => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch (e) {
    return err(`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }

  if (Array.isArray(parsed)) {
    return err("Paste one server's config, not a list — use 'Export all' to move multiple servers at once.");
  }
  if (!isPlainObject(parsed)) {
    return err('Config must be a JSON object.');
  }

  let name: string | undefined;
  let body: JsonObject;

  if (isPlainObject(parsed.mcpServers)) {
    const keys = Object.keys(parsed.mcpServers);
    if (keys.length === 0) return err("No servers found under 'mcpServers'.");
    if (keys.length > 1) {
      return err(
        `This dialog edits one server at a time — found ${keys.length}: ${keys
          .map((k) => `'${k}'`)
          .join(', ')}. Paste a single server's config, or copy one entry out of 'mcpServers'.`,
      );
    }
    name = keys[0];
    const inner = parsed.mcpServers[name];
    if (!isPlainObject(inner)) return err(`'mcpServers.${name}' must be an object.`);
    body = inner;
  } else if (Object.keys(parsed).length === 1 && !looksLikeServerBody(parsed)) {
    const [key] = Object.keys(parsed);
    const value = parsed[key];
    if (looksLikeServerBody(value)) {
      name = key;
      body = value;
    } else {
      body = parsed;
    }
  } else {
    body = parsed;
  }

  return parseServerBody(body, name);
};

const parseServerBody = (body: JsonObject, name: string | undefined): McpConfigParseResult => {
  let type: McpTransportType;
  const rawType = body.type;
  if (typeof rawType === 'string') {
    if (rawType === 'stdio' || rawType === 'http') {
      type = rawType;
    } else if (rawType === 'sse') {
      // This app's 'http' transport is StreamableHTTP — SSE servers are
      // mapped onto it as a simplification.
      type = 'http';
    } else {
      return err(`Unknown "type": "${rawType}" — expected "stdio" or "http".`);
    }
  } else {
    const hasCommand = typeof body.command === 'string' && body.command.length > 0;
    const hasUrl = typeof body.url === 'string' && body.url.length > 0;
    if (hasCommand && hasUrl) {
      return err(
        'Config has both "command" and "url" with no explicit "type" — add "type": "stdio" or "type": "http" to disambiguate.',
      );
    }
    if (hasCommand) type = 'stdio';
    else if (hasUrl) type = 'http';
    else return err('Config must include either "command" (stdio) or "url" (http).');
  }

  if (body.command !== undefined && typeof body.command !== 'string') {
    return err('"command" must be a string.');
  }
  if (body.args !== undefined && (!Array.isArray(body.args) || !body.args.every((a) => typeof a === 'string'))) {
    return err('"args" must be a list of strings.');
  }
  if (body.url !== undefined && typeof body.url !== 'string') {
    return err('"url" must be a string.');
  }
  if (body.headers !== undefined && !isStringRecord(body.headers)) {
    return err('"headers" must be an object of string values.');
  }
  if (body.env !== undefined && !isStringRecord(body.env)) {
    return err('"env" must be an object of string values.');
  }
  if (body.apiKey !== undefined && typeof body.apiKey !== 'string') {
    return err('"apiKey" must be a string.');
  }
  if (body.apiKeyExpression !== undefined && typeof body.apiKeyExpression !== 'string') {
    return err('"apiKeyExpression" must be a string.');
  }
  if (typeof body.apiKeyExpression === 'string' && body.apiKeyExpression && 'error' in parseExpression(body.apiKeyExpression)) {
    return err('"apiKeyExpression" must be ${env:NAME} or ${file:/path}.');
  }
  if (body.allowAttachments !== undefined && typeof body.allowAttachments !== 'boolean') {
    return err('"allowAttachments" must be a boolean.');
  }
  if (
    body.maxToolCalls !== undefined &&
    (typeof body.maxToolCalls !== 'number' || !Number.isInteger(body.maxToolCalls) || body.maxToolCalls < 0)
  ) {
    return err('"maxToolCalls" must be 0 (unlimited) or a positive integer.');
  }
  if (
    body.timeout !== undefined &&
    (typeof body.timeout !== 'number' || !Number.isInteger(body.timeout) || body.timeout <= 0)
  ) {
    return err('"timeout" must be a positive integer (milliseconds).');
  }
  if (body.tlsTrust !== undefined && body.tlsTrust !== 'system' && body.tlsTrust !== 'pinned') {
    return err('"tlsTrust" must be "system" or "pinned".');
  }
  if (
    body.pinnedKeySha256 !== undefined &&
    (typeof body.pinnedKeySha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(body.pinnedKeySha256))
  ) {
    return err('"pinnedKeySha256" must be a SHA-256 hash (64 hex characters).');
  }
  if (body.disabledTools !== undefined && !isStringArray(body.disabledTools)) {
    return err('"disabledTools" must be an array of strings.');
  }
  // A pin is only meaningful in pinned mode (and only for http) — dropped otherwise.
  const tlsTrust = type === 'http' && body.tlsTrust === 'pinned' ? 'pinned' : undefined;
  const pinnedKeySha256 =
    tlsTrust === 'pinned' && typeof body.pinnedKeySha256 === 'string' ? body.pinnedKeySha256.toLowerCase() : undefined;

  const value: ParsedMcpServerConfig = {
    ...(name !== undefined ? { name } : {}),
    type,
    ...(typeof body.command === 'string' ? { command: body.command } : {}),
    ...(Array.isArray(body.args) ? { args: body.args as string[] } : {}),
    ...(typeof body.url === 'string' ? { url: body.url } : {}),
    ...(isStringRecord(body.headers) ? { headers: body.headers } : {}),
    ...(isStringRecord(body.env) ? { env: body.env } : {}),
    ...(typeof body.apiKey === 'string' ? { apiKey: body.apiKey } : {}),
    ...(typeof body.apiKeyExpression === 'string' && body.apiKeyExpression ? { apiKeyExpression: body.apiKeyExpression } : {}),
    ...(typeof body.allowAttachments === 'boolean' ? { allowAttachments: body.allowAttachments } : {}),
    ...(typeof body.maxToolCalls === 'number' ? { maxToolCalls: body.maxToolCalls } : {}),
    ...(typeof body.timeout === 'number' ? { timeout: body.timeout } : {}),
    ...(tlsTrust ? { tlsTrust } : {}),
    ...(pinnedKeySha256 ? { pinnedKeySha256 } : {}),
    ...(Array.isArray(body.disabledTools) && body.disabledTools.length > 0 ? { disabledTools: body.disabledTools as string[] } : {}),
  };
  // Any `enabled` key on `body` is deliberately never read here.
  return { ok: true, value };
};

/**
 * Builds the plain per-server JSON body (canonical keys, gated by transport
 * type, plus this app's extra fields when non-default). Never includes
 * `name` (the caller owns naming — a dialog's Name field, or the key under
 * `mcpServers` for `serializeAllServersJson`) or `enabled` (connection state,
 * never portable config).
 */
export const serializeMcpServerConfig = (server: ParsedMcpServerConfig): Record<string, unknown> => {
  const out: Record<string, unknown> = { type: server.type };
  if (server.type === 'stdio') {
    if (server.command !== undefined) out.command = server.command;
    if (server.args !== undefined && server.args.length > 0) out.args = server.args;
    if (server.env !== undefined && Object.keys(server.env).length > 0) out.env = server.env;
  } else {
    if (server.url !== undefined) out.url = server.url;
    if (server.headers !== undefined && Object.keys(server.headers).length > 0) out.headers = server.headers;
    if (server.apiKey) out.apiKey = server.apiKey;
    if (server.apiKeyExpression) out.apiKeyExpression = server.apiKeyExpression;
    if (server.tlsTrust === 'pinned') {
      out.tlsTrust = 'pinned';
      if (server.pinnedKeySha256) out.pinnedKeySha256 = server.pinnedKeySha256;
    }
  }
  if (server.allowAttachments === false) out.allowAttachments = false;
  if (server.maxToolCalls !== undefined && server.maxToolCalls !== MCP_DEFAULT_TOOL_CALLS_PER_TURN) {
    out.maxToolCalls = server.maxToolCalls;
  }
  if (server.timeout !== undefined) out.timeout = server.timeout;
  if (server.disabledTools !== undefined && server.disabledTools.length > 0) out.disabledTools = server.disabledTools;
  return out;
};

/** Pretty JSON of ONE server's bare body — the dialog's "Edit (JSON)" view. */
export const serializeSingleServerJson = (server: ParsedMcpServerConfig): string =>
  JSON.stringify(serializeMcpServerConfig(server), null, 2);

/**
 * Pretty JSON of the whole `{ "mcpServers": { name: {...}, ... } }` document
 * — the "export all" feature. Matches `claude_desktop_config.json`'s shape,
 * so the file pastes/merges directly into that or Claude Code's MCP config,
 * and each entry can independently be re-imported into this app's dialog.
 * Name collisions (no DB uniqueness on server name) get deterministic
 * suffixes in list order: `"name"`, `"name (2)"`, `"name (3)"`, ...
 */
export const serializeAllServersJson = (servers: Array<ParsedMcpServerConfig & { name: string }>): string => {
  const seen = new Map<string, number>();
  const out: Record<string, unknown> = {};
  for (const server of servers) {
    const count = (seen.get(server.name) ?? 0) + 1;
    seen.set(server.name, count);
    const key = count > 1 ? `${server.name} (${count})` : server.name;
    out[key] = serializeMcpServerConfig(server);
  }
  return JSON.stringify({ mcpServers: out }, null, 2);
};

export type McpAllServersParseResult =
  | { ok: true; servers: ParsedMcpServerConfig[] }
  | { ok: false; error: string };

/**
 * Parses a WHOLE servers document — the "import" counterpart of
 * `serializeAllServersJson`'s "export all". Accepts:
 *  (a) `{ "mcpServers": { "<name>": {...}, ... } }` — the export format AND
 *      `claude_desktop_config.json` / Claude Code's MCP config shape, so a
 *      config file from those tools imports directly (any number of entries)
 *  (b) any single-server document `parseMcpServerConfigJson` accepts (bare
 *      body, wrapped single entry, bare name-keyed shorthand) — so the import
 *      button also works on a one-server file
 * Never throws. Per-entry errors are prefixed with the entry's key. Like the
 * single-server parser, any `enabled` key is deliberately never read —
 * connection state is not portable config.
 */
export const parseAllServersJson = (raw: string): McpAllServersParseResult => {
  const errAll = (error: string): McpAllServersParseResult => ({ ok: false, error });

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch (e) {
    return errAll(`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }

  if (Array.isArray(parsed)) {
    return errAll("Import expects an object (an exported 'mcpServers' document), not a JSON list.");
  }
  if (!isPlainObject(parsed)) {
    return errAll('Config must be a JSON object.');
  }
  if (parsed.mcpServers !== undefined && !isPlainObject(parsed.mcpServers)) {
    return errAll("'mcpServers' must be an object mapping server names to config bodies.");
  }

  const mcpServers = parsed.mcpServers;
  if (isPlainObject(mcpServers)) {
    const entries = Object.entries(mcpServers);
    if (entries.length === 0) return errAll("No servers found under 'mcpServers'.");
    const servers: ParsedMcpServerConfig[] = [];
    for (const [name, value] of entries) {
      if (!isPlainObject(value)) return errAll(`'mcpServers.${name}' must be an object.`);
      const result = parseServerBody(value, name);
      if (!result.ok) return errAll(`'mcpServers.${name}': ${result.error}`);
      servers.push(result.value);
    }
    return { ok: true, servers };
  }

  const single = parseMcpServerConfigJson(raw);
  if (!single.ok) return errAll(single.error);
  return { ok: true, servers: [single.value] };
};
