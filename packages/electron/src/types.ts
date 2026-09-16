export interface Session {
  id: string;
  name: string;
  model: string;
  systemPrompt: string;
  createdAt: number;
  updatedAt: number;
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
/**
 * A user-facing rule pairing a file type with the MCP tool that can read it.
 * Detected automatically from connected servers; the user can only switch a
 * detected pair off, never hand-edit the mapping.
 */
export interface FileHandler {
  /** MIME pattern: `application/pdf`, `image/*` or `*`. */
  mimePattern: string;
  /** Owning MCP server id — stable across server renames. */
  serverId: string;
  /** Display name of the owning server (for the Settings list). */
  serverName: string;
  /** Unqualified tool name as the server reports it. */
  toolName: string;
  /** inputSchema property that receives the file path. */
  pathArg: string;
}

export interface PrepareAttachmentsRequest {
  /** Every attachment id in the session, current turn included. */
  ids: string[];
  /** Real on-disk paths for this turn's files (webUtils), keyed by attachment id. */
  sourcePaths?: Record<string, string>;
  /** `<serverId>::<toolName>` pairs the user switched off. */
  disabledHandlers?: string[];
  /** Run a detected handler before the file reaches the model. */
  autoPreprocess: boolean;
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
  localPath?: string;
  error?: string;
}


export interface StreamingChunk {
  sessionId: string;
  chunk: string;
  done: boolean;
  messageId?: string;
}

export interface ElectronAPI {
  createSession: (name: string, model: string, systemPrompt?: string) => Promise<Session>;
  deleteSession: (id: string) => Promise<void>;
  renameSession: (id: string, name: string) => Promise<void>;
  getSession: (id: string) => Promise<Session | null>;
  getAllSessions: () => Promise<Session[]>;
  getMessages: (sessionId: string) => Promise<Message[]>;
  sendMessage: (sessionId: string, content: string, attachments?: Attachment[]) => AsyncIterable<string>;
  regenerateResponse: (messageId: string) => AsyncIterable<string>;
  addAttachment: (messageId: string, file: FileData) => Promise<void>;
  getFile: (attachmentId: string) => Promise<{ data: Uint8Array; mime: string }>;
  getAvailableModels: () => Promise<Model[]>;
}

// ── MCP (Model Context Protocol) ─────────────────────────────────────────────
/** MCP transport type. (Duplicated in the GUI types — the packages cannot import from each other.) */
export type McpTransportType = 'stdio' | 'http';

/** A configured MCP server — persisted in SQLite (schema v5). */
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

/** Tool-call progress event sent to the renderer during agentic generation (transient, not persisted). */
export interface ToolCallEvent {
  sessionId: string;
  callId: string;
  /** Qualified tool name (`sanitizedServerName__toolName`). */
  toolName: string;
  /** Display name of the owning MCP server. */
  serverName: string;
  status: 'calling' | 'done' | 'error';
  result?: string;
  error?: string;
}
