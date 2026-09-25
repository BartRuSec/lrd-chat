/** A session's chat state plus its owning category. */
export interface Session {
  id: string;
  name: string;
  model: string;
  systemPrompt: string;
  /** Owning category; `null` = top level ("No category"). Exactly one category per session; names need not be unique. */
  categoryId: string | null;
  createdAt: number;
  updatedAt: number;
}

/** 'all' = a session must contain every phrase; 'any' = at least one. */
export type CategoryFilterMatchMode = 'all' | 'any';

/**
 * A category's optional keyword filter. When `active`, it auto-assigns a
 * currently-uncategorized session whose message content matches, evaluated
 * in category `sort_order` (display order = filter priority). Editing a
 * filter never retroactively changes existing assignments.
 */
export interface CategoryFilter {
  phrases: string[];
  matchMode: CategoryFilterMatchMode;
  active: boolean;
}

/** Named session group rendered as a sidebar block. Display order is DB-owned (`sort_order`) and rides the query. */
export interface Category {
  id: string;
  name: string;
  /** Persisted collapse state (schema v12) — true = rows hidden. */
  collapsed: boolean;
  filter: CategoryFilter;
  createdAt: number;
  updatedAt: number;
}

/** Input for `setCategoryFilter` — the whole filter config, replaced wholesale. */
export interface CategoryFilterInput {
  phrases: string[];
  matchMode: CategoryFilterMatchMode;
  active: boolean;
}

/** Result of the bulk "apply to existing sessions" category-filter operation. */
export interface ApplyCategoryFilterResult {
  checked: number;
  assigned: number;
}

/** One session whose user/assistant messages contain the search query. */
export interface SessionSearchHit {
  sessionId: string;
  /** Number of indexed (user/assistant) messages in this session that match. */
  matchCount: number;
  /** Short excerpt from the first matching message around the match, or null. */
  snippet: string | null;
}

/** One persisted tool call, for the chips rendered under an assistant message. Field names match `ToolBlock` (GUI `turnReducer.ts`) minus its live-only `kind`/`round`. */
export interface MessageToolCall {
  callId: string;
  toolName: string;
  serverName: string;
  status: 'calling' | 'done' | 'error' | 'limited';
  result?: string;
  error?: string;
}

export interface Message {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  /** The per-request model that generated this message (assistant messages; undefined for user/system rows and legacy data). */
  model?: string;
  createdAt: number;
  attachments?: AttachmentMeta[];
  /** Tool calls made while producing this message (assistant rows only). */
  toolCalls?: MessageToolCall[];
}

/**
 * Return of `addMessage`/`messages:add` — the persisted message plus the
 * category auto-assigned as a side effect of this call, if any (only ever
 * set when the session was previously uncategorized and a matching active
 * keyword filter fired); `null` otherwise.
 */
export interface AddMessageResult extends Message {
  autoAssignedCategoryId: string | null;
}

export interface Attachment {
  id: string;
  messageId: string;
  filename: string;
  mimeType: string;
  data: Uint8Array;
  size: number;
}

/** Attachment metadata without the blob — safe to send over IPC and store on messages. */
export interface AttachmentMeta {
  id: string;
  messageId: string;
  filename: string;
  mimeType: string;
  size: number;
  /**
   * Qualified name of the MCP tool that extracted this attachment's text, when
   * one did. The text itself is NOT carried here — this row set crosses IPC for
   * the whole session on every load; the text comes back via `files:prepare`.
   */
  extractedBy?: string;
}

export interface Model {
  id: string;
  name: string;
  ownedBy: string;
  maxContextTokens?: number;
}

/** OpenAI chat-completions content part (multimodal messages). */
export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  /** Plain text, or content parts when the message carries attachments. */
  content: string | ChatContentPart[];
}

/**
 * A message in the agentic working set — a superset of `ChatMessage` that
 * carries the tool-calling roles/blocks (OpenAI wire shape). The Anthropic
 * wire conversion happens in `ipc/anthropic.ts`.
 */
export interface AgenticMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  /** Plain text, content parts, or null (an assistant tool-call round). */
  content: string | ChatContentPart[] | null;
  /** role 'tool': the assistant tool call this message answers. */
  tool_call_id?: string;
  /** role 'assistant': the tool calls requested in this message. */
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
}

/**
 * The wire protocol of the configured backend. `openai` is the default and
 * fully backward compatible; `anthropic` switches the request/response/SSE
 * handling to the standard Anthropic Messages API. (Duplicated in the GUI
 * types — the packages cannot import from each other.)
 */
export type ApiType = 'openai' | 'anthropic';

/**
 * Categorization of a connection-test failure. The IPC handler is the
 * authoritative owner of the HTTP-status → errorKind mapping; the GUI only
 * formats a received errorKind into a human-readable string.
 */
export type EndpointErrorKind =
  | 'invalid-url'
  | 'unreachable'
  | 'not-compatible'
  | 'auth-required'
  | 'unknown';

/** Result of the capability probe (`ai:testConnection`). */
export interface EndpointCheckResult {
  ok: boolean;
  compatible?: boolean;
  models?: Model[];
  errorKind?: EndpointErrorKind;
  message?: string;
}

export interface FileData {
  name: string;
  mimeType: string;
  data: Uint8Array;
  /**
   * The file's real path, from `webUtils.getPathForFile`. Never persisted —
   * it is stale the moment the user moves the file — and never sent to the
   * model; it only spares `files:prepare` from copying a file that already
   * exists on disk.
   */
  sourcePath?: string;
}
export interface PrepareAttachmentsRequest {
  /** Every attachment id in the session, current turn included. */
  ids: string[];
  /** Real on-disk paths for this turn's files (webUtils), keyed by attachment id. */
  sourcePaths?: Record<string, string>;
  /** Tell the model where the file is when nothing could read it. */
  exposeLocalPaths: boolean;
}

/** A file an MCP tool produced during a response, noticed from its arguments. */
export interface ArtifactEvent {
  sessionId: string;
  filename: string;
  mimeType: string;
  size: number;
  path: string;
}

/** What the main process worked out about one attachment before the request. */
export interface PreparedAttachment {
  id: string;
  extractedText?: string;
  extractedBy?: string;
  /** Display name of the MCP server that read (or failed to read) the file. */
  serverName?: string;
  /** Unqualified tool name, for the tool chip shown to the user. */
  toolName?: string;
  localPath?: string;
  error?: string;
}


// ── MCP (Model Context Protocol) ─────────────────────────────────────────────
/** MCP transport type. (Duplicated in the GUI types — the packages cannot import from each other.) */
export type McpTransportType = 'stdio' | 'http';

/** A configured MCP server — persisted in SQLite (schema v9). */
export interface McpServer {
  id: string;
  name: string;
  type: McpTransportType;
  /** stdio: executable to spawn. */
  command?: string;
  /** stdio: argument list. */
  args?: string[];
  /** http: endpoint URL. */
  url?: string;
  /** http: extra request headers. */
  headers?: Record<string, string>;
  /** stdio: environment variables applied to the spawned process (merged over the base env — server values win). */
  env?: Record<string, string>;
  /** http: API key — sent as `Authorization: Bearer <apiKey>` on every request. */
  apiKey?: string;
  enabled: boolean;
  /**
   * Whether this server's tools may be used on attached files. Detection is
   * automatic, so this is the one place the user can say "not this server" —
   * e.g. a web-search server whose tools take a URL, not a document.
   */
  allowAttachments?: boolean;
  /**
   * Maximum number of tool calls THIS server may execute in one chat turn
   * (the agentic loop of a single user message). 0 = unlimited, otherwise a
   * positive integer with no upper bound. Absent (legacy row/input) → 8.
   */
  maxToolCalls?: number;
  /** Per-server connection timeout override, in milliseconds. Undefined → the global `MCP_CONNECT_TIMEOUT` default. */
  timeout?: number;
  createdAt: number;
  updatedAt: number;
}

/** Input for creating an MCP server (no id/timestamps — assigned by the DB layer). */
export type NewMcpServerInput = Omit<McpServer, 'id' | 'createdAt' | 'updatedAt'>;

/** Connection state of a single MCP server as tracked by the main-process manager. */
export interface McpServerStatus {
  serverId: string;
  status: 'connected' | 'disconnected' | 'connecting' | 'error';
  error?: string;
  tools?: McpToolInfo[];
}

/** A tool exposed by an MCP server. */
export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

/** OpenAI chat-completions `tools` entry — the shape injected into the request body. */
export interface LlmTool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

/**
 * The stream protocol is NOT duplicated here: `StreamEvent` / `StreamEnvelope`
 * live once in `packages/shared/src/stream.ts` and are imported by both
 * processes through the `@lrdchat/*` alias.
 */
export type { StreamEvent, StreamEnvelope, GenerationErrorKind } from '@lrdchat/stream';
