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

/** Attachment metadata without the blob — rendered on message bubbles. */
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
 * The wire protocol of the configured backend. `openai` is the default and
 * fully backward compatible; `anthropic` switches the request/response/SSE
 * handling to the standard Anthropic Messages API. (Duplicated in
 * electron/src/types.ts — the packages cannot import from each other.)
 */
export type ApiType = 'openai' | 'anthropic';

export interface Settings {
  apiEndpoint: string;
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
  selectedModel: string;
  /**
   * The backend's wire protocol. Defaults to `openai` (backward compatible);
   * legacy persisted settings without this field merge to `openai`.
   */
  apiType: ApiType;
  /**
   * Context window of the selected model, in tokens. The backend's /models
   * response does not report it, so without this the app assumes 8192 and
   * silently wastes most of a large-context model. Unset → DEFAULT_CONTEXT_TOKENS.
   */
  contextTokens?: number;
  /** Run an auto-detected MCP tool on a file the model cannot read inline. */
  autoPreprocess?: boolean;
  /** Tell the model where an attached file is on disk. */
  exposeAttachmentPaths?: boolean;
  /** `<serverId>::<toolName>` file handlers the user switched off. */
  disabledFileHandlers?: string[];
  // Optional bearer token / API key for hosted OpenAI-compatible backends.
  // Held in memory only; at rest it is encrypted with the OS keychain
  // (safeStorage) via the settings:* IPC — never persisted to localStorage.
  apiKey?: string;
}

/**
 * Categorization of a connection-test failure. The IPC handler is the
 * authoritative owner of the HTTP-status → errorKind mapping; the GUI only
 * formats a received errorKind into a human-readable string.
 */
/**
 * GUI-only reachability indicator for the AI backend. Derived from a
 * GUI-initiated `getAvailableModels` fetch; never serialized over IPC.
 */
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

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

export interface Theme {
  mode: 'dark' | 'light';
  skin: ThemeSkin;
}

export type ThemeSkin = 'dark' | 'midnight' | 'graphite' | 'ocean' | 'forest' | 'sunset' | 'plum';

export interface FileData {
  name: string;
  mimeType: string;
  data: Uint8Array;
  /** Real on-disk path (webUtils); never persisted, never sent to the model. */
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


export interface BackgroundGenerationToast {
  open: boolean;
  sessionId: string;
  sessionName: string;
  isError?: boolean;
  content?: string;
  createdAt: number;
}

/** One in-flight generation for a session. */
export interface GeneratingSessionEntry {
  abortController: AbortController;
  startedAt: number;
}

/** A completed background response awaiting user attention. */
export interface PendingResponseEntry {
  chunks: string[];
  messageId: string;
  createdAt: number;
}

// ── MCP (Model Context Protocol) ─────────────────────────────────────────────
/** MCP transport type. (Duplicated in electron/src/types.ts — the packages cannot import from each other.) */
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

/**
 * Transient tool-call UI state during agentic generation (in-memory only,
 * never persisted to the DB).
 */
export interface ToolCallState {
  callId: string;
  /** Qualified tool name (`sanitizedServerName__toolName`). */
  toolName: string;
  /** Display name of the owning MCP server. */
  serverName: string;
  status: 'calling' | 'done' | 'error';
  result?: string;
  error?: string;
}

/** Tool-call progress event received from the main process. */
export interface ToolCallEvent {
  sessionId: string;
  callId: string;
  toolName: string;
  serverName: string;
  status: 'calling' | 'done' | 'error';
  result?: string;
  error?: string;
}

export interface LRDChatAPI {
  createSession: (name: string, model: string, systemPrompt?: string) => Promise<Session>;
  deleteSession: (id: string) => Promise<void>;
  renameSession: (id: string, name: string) => Promise<void>;
  getSession: (id: string) => Promise<Session | null>;
  getAllSessions: () => Promise<Session[]>;
  getMessages: (sessionId: string) => Promise<Message[]>;
  addMessage: (message: Omit<Message, 'createdAt'>) => Promise<Message>;
  streamMessage: (
    sessionId: string,
    messages: ChatMessage[],
    apiEndpoint: string,
    temperature?: number,
    maxTokens?: number,
    model?: string,
    apiKey?: string,
    // Optional (not last-required) — a required parameter may not follow
    // `apiKey?`; the main process guards a missing value with DEFAULT_API_TYPE.
    apiType?: ApiType,
  ) => void;
  onStreamChunk: (cb: (data: { sessionId: string; chunk: string }) => void) => () => void;
  onStreamDone: (cb: (data: { sessionId: string; content: string; model?: string }) => void) => () => void;
  onStreamError: (cb: (data: { sessionId: string; error: string }) => void) => () => void;
  onStreamThinking: (cb: (data: { sessionId: string }) => void) => () => void;
  onStreamThinkingDone: (cb: (data: { sessionId: string }) => void) => () => void;
  addAttachment: (messageId: string, file: FileData) => Promise<AttachmentMeta>;
  prepareAttachments: (req: PrepareAttachmentsRequest) => Promise<PreparedAttachment[]>;
  detectFileHandlers: () => Promise<FileHandler[]>;
  onStreamArtifact: (cb: (data: ArtifactEvent) => void) => () => void;
  saveArtifact: (filePath: string, suggestedName: string) => Promise<boolean>;
  readArtifact: (filePath: string) => Promise<FileData | null>;
  getPathForFile: (file: File) => string;
  getFile: (attachmentId: string) => Promise<{ data: Uint8Array; mime: string }>;
  loadApiKey: () => Promise<string | null>;
  saveApiKey: (apiKey: string) => Promise<void>;
  getAvailableModels: (apiEndpoint: string, apiKey?: string, apiType?: ApiType) => Promise<Model[]>;
  generateTitle: (params: {
    userMessage: string;
    apiEndpoint: string;
    model: string;
    systemPrompt?: string;
    temperature?: number;
    maxTokens?: number;
    apiKey?: string;
    apiType?: ApiType;
  }) => Promise<string>;
  testConnection: (apiEndpoint: string, apiKey?: string, apiType?: ApiType) => Promise<EndpointCheckResult>;
  abortStream: (sessionId: string) => void;
  // MCP (Model Context Protocol) server management.
  mcpList: () => Promise<McpServer[]>;
  mcpAdd: (input: NewMcpServerInput) => Promise<McpServer>;
  mcpUpdate: (id: string, input: NewMcpServerInput) => Promise<McpServer>;
  mcpDelete: (id: string) => Promise<void>;
  mcpSetEnabled: (id: string, enabled: boolean) => Promise<void>;
  mcpStatus: () => Promise<McpServerStatus[]>;
  mcpConnect: (id: string) => Promise<McpServerStatus>;
  mcpDisconnect: (id: string) => Promise<void>;
  onStreamToolCall: (cb: (data: ToolCallEvent) => void) => () => void;
  onStreamToolResult: (cb: (data: ToolCallEvent) => void) => () => void;
}
