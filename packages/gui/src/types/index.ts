/**
 * The stream protocol is NOT duplicated here: `StreamEvent` / `StreamEnvelope`
 * live once in `packages/shared/src/stream.ts` and are imported by both
 * processes through the `@lrdchat/*` alias.
 */
export type { StreamEvent, StreamEnvelope, GenerationErrorKind } from '@lrdchat/stream';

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
  /** Optional extra signal for classification — distinguishes this category from similarly-named ones. Never required. (Duplicated in electron/src/types.ts — the packages cannot import from each other.) */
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

/** Result of "Autoclassify" — classifying every unassigned session against every active category. */
export interface ClassifyAllResult {
  checked: number;
  assigned: number;
}

/**
 * Result of classifying one session (`categor:classifySession`) — see
 * `packages/electron/src/classification/embeddingClassifier.ts` for the decision rule.
 * `score`/`runnerUp` are included even on `'no-match'` so the caller can log
 * them for threshold calibration.
 */
export interface ClassifySessionResult {
  outcome: 'classified' | 'no-match' | 'skipped';
  categoryId: string | null;
  score?: number;
  runnerUp?: { categoryId: string; score: number };
}

/** Result of `checkCalibrationEligibility` — whether enough labeled data exists for the calibration test to be meaningful. (Duplicated in electron/src/types.ts.) */
export interface CalibrationEligibility {
  eligible: boolean;
  qualifyingCategoryCount: number;
  totalLabeledSessions: number;
  perCategory: Array<{ categoryId: string; count: number }>;
}

/** Result of `calibrateMatching` — see `packages/electron/src/classification/matchCalibration.ts` for the methodology. */
export interface CalibrationResult {
  proposedThreshold: number;
  proposedMargin: number;
  sampleSize: number;
  current: { correct: number; wrong: number; skipped: number };
  proposed: { correct: number; wrong: number; skipped: number };
}

export type CalibrationOutcome = { eligible: true; result: CalibrationResult } | { eligible: false };

/**
 * Which backend computes embeddings — `'local'` (default): a downloaded
 * on-device model, no chat-connection dependency at all. `'api'`: the chat
 * connection's own OpenAI-compatible endpoint (only viable when
 * `apiType === 'openai'`). (Duplicated in electron/src/types.ts.)
 */
export type EmbeddingsProvider = 'local' | 'api';

/** Everything `classifySession`/`classifyAll` need to dispatch to the right embeddings backend. */
export interface EmbeddingsConfig {
  /** Missing/undefined (e.g. settings persisted before this field existed) is treated as `'local'`, matching the Settings store's actual default. */
  embeddingsProvider?: EmbeddingsProvider;
  localEmbeddingsModelId?: string;
  embeddingsModel?: string;
  apiEndpoint?: string;
  apiKey?: string;
  apiType?: ApiType;
  /** Overrides `EMBEDDING_MATCH_FLOOR` for `pickBestCategory` — unset uses the default. */
  matchThreshold?: number;
  /** Overrides `EMBEDDING_MATCH_MARGIN` for `pickBestCategory` — unset uses the default. */
  matchMargin?: number;
  /** Master on/off for auto-classification. `false` skips classifySession/classifyAll entirely. Unset/true = enabled. */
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

/** One `embed:downloadModel` progress tick. */
export interface EmbedDownloadProgress {
  modelId: string;
  status: string;
  file?: string;
  loaded?: number;
  total?: number;
}

/** One session whose user/assistant messages contain the search query. */
export interface SessionSearchHit {
  sessionId: string;
  /** Number of indexed (user/assistant) messages in this session that match. */
  matchCount: number;
  /** Short excerpt from the first matching message around the match, or null. */
  snippet: string | null;
}

/** One persisted tool call, for the chips rendered under an assistant message. Field names match `ToolBlock` (`utils/turnReducer.ts`) minus its live-only `kind`/`round`. */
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
  /** Tell the model where an attached file is on disk. */
  exposeAttachmentPaths?: boolean;
  /** Whether the composer shows a per-message reasoning on/off toggle. No model-capability detection — sent regardless and ignored by models that don't reason. */
  reasoningControlEnabled?: boolean;
  /** Per-message reasoning on/off, remembered while reasoningControlEnabled is on. */
  reasoningEnabled?: boolean;
  // Optional bearer token / API key for hosted OpenAI-compatible backends.
  // Held in memory only; at rest it is encrypted with the OS keychain
  // (safeStorage) via the settings:* IPC — never persisted to localStorage.
  apiKey?: string;
  /**
   * Which embeddings backend category auto-classification uses. Default
   * `'local'` — a downloaded on-device model, zero chat-connection
   * dependency. `'api'` reuses the chat connection's endpoint/key with a
   * manually-typed model id (`embeddingsModel`) — only viable when
   * `apiType === 'openai'` (Anthropic has no embeddings API at all — see
   * `packages/electron/src/embeddings/embeddings.ts`'s `resolveEmbeddings`).
   */
  embeddingsProvider?: EmbeddingsProvider;
  /** 'local' mode: the curated model id to use — see `LOCAL_EMBEDDING_MODELS` in `@lrdchat/constants`. */
  localEmbeddingsModelId?: string;
  /**
   * 'api' mode: the manually-typed embedding model id (e.g.
   * 'text-embedding-3-small'). Empty/unset → API mode is a no-op.
   */
  embeddingsModel?: string;
  /** Overrides `EMBEDDING_MATCH_FLOOR` for auto-classification. Unset → the built-in default. */
  embeddingsMatchThreshold?: number;
  /** Overrides `EMBEDDING_MATCH_MARGIN` for auto-classification. Unset → the built-in default. */
  embeddingsMatchMargin?: number;
  /**
   * Master on/off for embedding-based auto-classification — both the automatic per-turn
   * classify and the "Autoclassify" button. Default `true`. Independent of, and layered on
   * top of, `isEmbeddingsReady()` — see `isAutoClassifyEnabled()` in `hooks/useSettings.ts`.
   */
  autoClassifyEnabled?: boolean;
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

/** A queued notification. Rendered by the single `ToastHost`. */
export interface Toast {
  id: string;
  severity: 'success' | 'info' | 'warning' | 'error';
  message: string;
  /** Optional single action button, e.g. "Open chat" on a background failure. */
  action?: { label: string; onClick: () => void };
}

/** A toast as callers raise it — the id is assigned by the store. */
export type ToastInput = Omit<Toast, 'id'>;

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


/**
 * In-flight generations are tracked as `TurnState` records
 * (`utils/turnReducer.ts`), keyed by session in `chatStore.turns`.
 */

/** A completed background response awaiting user attention. */
export interface PendingResponseEntry {
  messageId: string;
  createdAt: number;
}

// ── MCP (Model Context Protocol) ─────────────────────────────────────────────
/** MCP transport type. (Duplicated in electron/src/types.ts — the packages cannot import from each other.) */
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

/**
 * Transient tool-call UI state now lives on the turn as a `TurnBlock` of kind
 * 'tool' (`utils/turnReducer.ts`) — it is part of the answer's block list,
 * not a parallel array.
 */

export type { LRDChatAPI } from '@lrdchat-electron/preload';
