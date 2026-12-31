import type { ApiType, ChatContentPart, EmbeddingsProvider } from '@lrd-chat/shared/types';

/**
 * Types shared with the renderer live once in `@lrd-chat/shared/types`; they
 * are re-exported here so every `from '../types.js'` import keeps working.
 * Only main-process-local types are declared in this file.
 */
export type {
  Session,
  Category,
  CategoryContentInput,
  EmbeddingsProvider,
  LocalEmbeddingModelStatus,
  ClassifyAllResult,
  ClassifySessionResult,
  CalibrationEligibility,
  CalibrationResult,
  CalibrationOutcome,
  SessionSearchHit,
  MessageToolCall,
  Message,
  Attachment,
  AttachmentMeta,
  Model,
  ChatContentPart,
  ChatMessage,
  ApiType,
  EndpointErrorKind,
  EndpointCheckResult,
  ConnectionStatus,
  ConnectionState,
  FileData,
  PrepareAttachmentsRequest,
  ArtifactEvent,
  PreparedAttachment,
  McpTransportType,
  McpServer,
  McpServerView,
  NewMcpServerInput,
  McpServerStatus,
  McpToolInfo,
  RendererLogEntry,
} from '@lrd-chat/shared/types';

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
  /** Wins over `apiKey` when non-empty — resolved lazily by `embeddings/` at embed time. */
  apiKeyExpression?: string;
  apiType?: ApiType;
  /** Overrides `EMBEDDING_MATCH_FLOOR` for `pickBestCategory` — unset uses the default. */
  matchThreshold?: number;
  /** Overrides `EMBEDDING_MATCH_MARGIN` for `pickBestCategory` — unset uses the default. */
  matchMargin?: number;
  /** Master on/off for auto-classification. `false` skips classifySession/classifyAll entirely, before touching any embeddings backend. Unset/true = enabled. */
  autoClassifyEnabled?: boolean;
}

/** One `embed:downloadModel` progress tick, pushed over `EMBED_DOWNLOAD_PROGRESS_CHANNEL`. */

export interface EmbedDownloadProgress {
  modelId: string;
  status: string;
  file?: string;
  loaded?: number;
  total?: number;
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

/** OpenAI chat-completions `tools` entry — the shape injected into the request body. */

export interface LlmTool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}
