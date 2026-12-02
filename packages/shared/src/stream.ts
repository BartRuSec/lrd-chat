/**
 * The AI streaming protocol — the single source of truth for what the main
 * process sends the renderer during a generation turn.
 *
 * Both packages import this file through the `@lrd-chat/shared/*` alias; it is
 * declared exactly once, like the other cross-process types in `types.ts`.
 *
 * Everything travels on ONE ipc channel, `ai:stream-event`, wrapped in a
 * `StreamEnvelope`. Adding a new kind of progress report means adding one
 * variant to `StreamEvent` — not a channel, a preload method, a subscription
 * and two duplicated types.
 */

/** The single main→renderer streaming channel. */
export const STREAM_EVENT_CHANNEL = 'ai:stream-event';

/**
 * Stable classification of a failed generation. The main process owns the
 * mapping (it is where the HTTP status and the thrown error actually live);
 * the renderer only formats a received kind into a sentence. Same ownership
 * split as `ai:testConnection` → `EndpointErrorKind`.
 */
export type GenerationErrorKind =
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'rate-limited'
  | 'unreachable'
  | 'no-response'
  | 'timeout'
  | 'empty-response'
  | 'truncated'
  | 'empty-messages'
  | 'no-model'
  | 'aborted'
  | 'other';

/** One progress report from a generation turn. */
export type StreamEvent =
  /** The model entered its reasoning phase (`reasoning_content` / `thinking`). */
  | { type: 'thinking-start' }
  /** The reasoning phase ended and answer text is starting. */
  | { type: 'thinking-end' }
  /** A piece of answer text. Emitted live for every round. */
  | { type: 'text-delta'; text: string }
  /** An MCP tool call started. */
  | { type: 'tool-call'; callId: string; toolName: string; serverName: string }
  /**
   * An MCP tool call settled. `status: 'limited'` means the call was never
   * executed because the server's per-turn call budget was already spent —
   * distinct from `'error'` (the call ran and genuinely failed) so the UI
   * doesn't render a blocked-by-budget call as if something broke.
   */
  | { type: 'tool-result'; callId: string; toolName: string; serverName: string; status: 'done' | 'error' | 'limited'; result?: string; error?: string }
  /** A file an MCP tool produced during this turn. */
  | { type: 'artifact'; filename: string; mimeType: string; size: number; path: string }
  /** The turn completed. `content` is the answer the main process assembled. */
  | { type: 'done'; content: string; model?: string }
  /**
   * The turn failed. `kind`/`status` are what the UI renders; `raw` is for
   * `console.error` only and must never be shown (it can carry endpoint
   * internals and must never carry a credential).
   */
  | { type: 'error'; kind: GenerationErrorKind; status?: number; raw: string }
  /**
   * The turn is over AND the main process has persisted its outcome (the
   * assistant row and stop/fail marker). Always the last event of a turn,
   * sent after `done`/`error` — or on its own for a turn that was aborted.
   * `status` is the authoritative outcome; the renderer reacts (toast, cache
   * prime, dropping the live bubble) only on this event, never on `done`.
   */
  | { type: 'settled'; status: 'done' | 'error' | 'aborted' }
  /**
   * Post-turn classification assigned the session to a category. May arrive
   * after `settled`, once the renderer has already dropped the turn — the
   * renderer handles it independent of any open turn.
   */
  | { type: 'session-categorized'; categoryId: string };

/** The wire envelope every `StreamEvent` travels in. */
export interface StreamEnvelope {
  sessionId: string;
  /** This generation turn. Events from a superseded turn are dropped. */
  turnId: string;
  /**
   * Agentic round index (0-based). Makes the round boundary a fact rather
   * than something the renderer has to infer from event ordering — the
   * renderer drops a round's text once that round turns out to be a
   * tool-calling round.
   */
  round: number;
  event: StreamEvent;
}
