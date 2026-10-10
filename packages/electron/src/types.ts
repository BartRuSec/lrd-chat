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

/** Named session group rendered as a sidebar block. Display order is DB-owned (`sort_order`) and rides the query. */
export interface Category {
  id: string;
  name: string;
  /** Optional extra signal for classification — distinguishes this category from similarly-named ones. Never required. */
  description: string;
  /** Persisted collapse state (schema v12) — true = rows hidden. */
  collapsed: boolean;
  /** Whether this category participates in embedding-based auto-classification (schema v5; renamed from the old keyword filter's `active`). */
  autoClassifyActive: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Input for `setCategoryContent` — name/description/auto-classify flag, replaced wholesale. */
export interface CategoryContentInput {
  name: string;
  description: string;
  active: boolean;
}

/**
 * Which backend computes embeddings — `'local'` (default): a downloaded
 * on-device model, no chat-connection dependency at all. `'api'`: the chat
 * connection's own OpenAI-compatible endpoint (only viable when
 * `apiType === 'openai'` — Anthropic has no embeddings endpoint at all).
 */
export type EmbeddingsProvider = 'local' | 'api';

/**
 * Everything `categor:classifySession`/`categor:classifyAll` need to
 * dispatch to the right embeddings backend — only the fields the selected
 * `embeddingsProvider` actually uses are read; the rest are ignored (kept
 * optional so the renderer can pass its full settings snapshot regardless
 * of which provider is active).
 */
export interface EmbeddingsConfig {
  /** Missing/undefined (e.g. settings persisted before this field existed) is treated as `'local'`, matching the Settings store's actual default. */
  embeddingsProvider?: EmbeddingsProvider;
  /** 'local' mode: the curated model id to use (see `LOCAL_EMBEDDING_MODELS`). */
  localEmbeddingsModelId?: string;
  /** 'api' mode: the manually-typed embeddings model id. */
  embeddingsModel?: string;
  /** 'api' mode: reused from the chat connection. */
  apiEndpoint?: string;
  apiKey?: string;
  apiType?: ApiType;
  /** Overrides `EMBEDDING_MATCH_FLOOR` for `pickBestCategory` — unset uses the default. */
  matchThreshold?: number;
  /** Overrides `EMBEDDING_MATCH_MARGIN` for `pickBestCategory` — unset uses the default. */
  matchMargin?: number;
  /** Master on/off for auto-classification. `false` skips classifySession/classifyAll entirely, before touching any embeddings backend. Unset/true = enabled. */
  autoClassifyEnabled?: boolean;
}

/** One curated local embedding model's metadata plus its on-disk download state. */
export interface LocalEmbeddingModelStatus {
  id: string;
  label: string;
  approxSizeMb: number;
  languageNote: string;
  downloaded: boolean;
}

/** One `embed:downloadModel` progress tick, pushed over `EMBED_DOWNLOAD_PROGRESS_CHANNEL`. */
export interface EmbedDownloadProgress {
  modelId: string;
  status: string;
  file?: string;
  loaded?: number;
  total?: number;
}

/** Result of "Autoclassify" — classifying every unassigned session against every active category. */
export interface ClassifyAllResult {
  checked: number;
  assigned: number;
}

/**
 * Result of classifying one session (`categor:classifySession`) — see
 * `packages/electron/src/classification/classification.classifier.ts` for the decision rule.
 * `score`/`runnerUp` are included even on `'no-match'` so the caller can log
 * them for threshold calibration.
 */
export interface ClassifySessionResult {
  outcome: 'classified' | 'no-match' | 'skipped';
  categoryId: string | null;
  score?: number;
  runnerUp?: { categoryId: string; score: number };
}

/** Result of `categor:checkCalibrationEligibility` — whether enough labeled data exists for the calibration test to be meaningful. */
export interface CalibrationEligibility {
  eligible: boolean;
  qualifyingCategoryCount: number;
  totalLabeledSessions: number;
  perCategory: Array<{ categoryId: string; count: number }>;
}

/** Result of `categor:calibrateMatching` — see `classification/classification.calibration.ts` for the methodology. */
export interface CalibrationResult {
  proposedThreshold: number;
  proposedMargin: number;
  sampleSize: number;
  current: { correct: number; wrong: number; skipped: number };
  proposed: { correct: number; wrong: number; skipped: number };
}

export type CalibrationOutcome = { eligible: true; result: CalibrationResult } | { eligible: false };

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

/**
 * The backend reachability indicator — `disconnected` (not reached or
 * invalid endpoint), `connecting` (a check is in flight), `connected`
 * (models fetched). Owned by the main process and served over
 * `ai:connectionState`. (Duplicated in the GUI types — the packages cannot
 * import from each other.)
 */
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

/**
 * The main process's cached backend connection state — which models the
 * configured endpoint last reported and whether it is reachable. Read over
 * `ai:connectionState` (cheap cache read), refreshed by a main-side check
 * (startup, a connection-relevant settings write, a stream error, or an
 * explicit `ai:checkConnection`).
 */
export interface ConnectionState {
  status: ConnectionStatus;
  models: Model[];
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

/** A configured MCP server — persisted in the settings store's `mcpServers` field (`<userData>/settings.json`). */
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

/** What the renderer receives for an MCP server — `apiKey` is never crossed over IPC. */
export type McpServerView = Omit<McpServer, 'apiKey'> & { hasApiKey: boolean };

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
 * A renderer-side error the GUI routes to the main process for logging (F3.6)
 * — the payload of the `log:write` IPC channel. `source` names the originating
 * `window` event so the main process can tell a thrown error from an unhandled
 * promise rejection. The main process logs it through its (redacting) logger;
 * it is NOT shown to the user — that is the GUI toast's job, raised in the same
 * handler before this channel is called.
 */
export interface RendererLogEntry {
  /** Which `window` event fired: a thrown error or an unhandled promise rejection. */
  source: 'window.onerror' | 'window.unhandledrejection';
  /** The error's message (the user-safe string — no endpoint internals beyond what the message carries). */
  message: string;
  /** The error's stack, when the offending value was an `Error`. */
  stack?: string;
}

/**
 * The stream protocol is NOT duplicated here: `StreamEvent` / `StreamEnvelope`
 * live once in `packages/shared/src/stream.ts` and are imported by both
 * processes through the `@lrd-chat/shared/*` alias.
 */
export type { StreamEvent, StreamEnvelope, GenerationErrorKind } from '@lrd-chat/shared/stream';
