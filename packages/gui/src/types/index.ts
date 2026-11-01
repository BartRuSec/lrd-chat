/**
 * The stream protocol lives once in `packages/shared/src/stream.ts`.
 */
export type { StreamEvent, StreamEnvelope, GenerationErrorKind } from '@lrd-chat/shared/stream';

/**
 * Types shared with the main process live once in `@lrd-chat/shared/types`
 * (and `@lrd-chat/shared/settings` for the settings shape); they are
 * re-exported here so every existing `import type { … } from '../types'`
 * keeps working. Only renderer-local types are declared in this file.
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
  McpTlsTrust,
  McpServer,
  McpServerView,
  NewMcpServerInput,
  McpServerStatus,
  McpToolInfo,
  RendererLogEntry,
} from '@lrd-chat/shared/types';
export type { AppSettings as Settings, SettingsSnapshot } from '@lrd-chat/shared/settings';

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

/**
 * In-flight generations are tracked as `TurnState` records
 * (`@lrd-chat/shared/turn`), keyed by session in `chatStore.turns`.
 */

/** A completed background response awaiting user attention. */
export interface PendingResponseEntry {
  messageId: string;
  createdAt: number;
}


/** `window.electron`'s type — the one accepted type-only import from the electron package (derived from the preload's runtime object). */
export type { LRDChatAPI } from '@lrd-chat/electron/preload';
