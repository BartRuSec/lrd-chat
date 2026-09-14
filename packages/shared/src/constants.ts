export const DEFAULT_API_ENDPOINT = 'http://localhost:8000/v1';
export const DEFAULT_MODEL = 'qwen/qwen3.6-35b-a3b';
export const FETCH_TIMEOUT = 15000;

/** Default API type — OpenAI-compatible is fully backward compatible. */
export const DEFAULT_API_TYPE = 'openai' as const;

/** Anthropic API version header value (`anthropic-version`). */
export const ANTHROPIC_VERSION = '2023-06-01';

// ── MCP (Model Context Protocol) ─────────────────────────────────────────────
/** Timeout for connecting to an MCP server (connect + listTools). */
export const MCP_CONNECT_TIMEOUT = 15000;
/** Timeout for a single MCP tool call. */
export const MCP_TOOL_CALL_TIMEOUT = 60000;
/** Maximum agentic rounds (model → tool calls → results) before forcing a stop. */
export const MCP_MAX_AGENTIC_ROUNDS = 8;
/** Maximum characters of a single tool result fed back to the model. */
export const MCP_TOOL_RESULT_CAP = 20000;
/** GUI status polling while any server status is `connecting`. */
export const MCP_SETTLE_POLL_INTERVAL_MS = 1500;
/** Maximum duration of a GUI status settle-poll (bounded, single-flight). */
export const MCP_SETTLE_POLL_CAP_MS = 20000;
