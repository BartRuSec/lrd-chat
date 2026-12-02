import { APICallError } from 'ai';
import type { GenerationErrorKind } from '@lrd-chat/shared/stream';

/**
 * A non-OK HTTP response from the AI endpoint. Still used by the plain HTTP
 * paths (the models/connection probes and session titling) — the
 * streaming path's HTTP layer is now owned by `@ai-sdk/openai-compatible` /
 * `@ai-sdk/anthropic`, which throw `APICallError` instead (handled below).
 * Carrying the status on the error object is what lets `toStreamError`
 * classify without parsing a message — the GUI used to regex
 * `/returned (\d{3})/` out of a formatted string, which silently broke
 * whenever the wording changed.
 */
export class StreamHttpError extends Error {
  readonly status: number;

  constructor(status: number, statusText: string) {
    super(`AI endpoint returned ${status} ${statusText}`);
    this.name = 'StreamHttpError';
    this.status = status;
  }
}

/** Raised when the request succeeded but the body cannot be streamed. */
export class NoResponseBodyError extends Error {
  constructor() {
    super('No response body reader');
    this.name = 'NoResponseBodyError';
  }
}

/**
 * Raised when the backend produced no content chunk within the configured
 * response timeout. The SDK tears the call down with an abort that looks the
 * same as a user Stop, so `runStreamTurn` tells them apart by whether OUR
 * controller was aborted.
 */
export class FirstChunkTimeoutError extends Error {
  constructor(seconds: number) {
    super(`No response from the AI endpoint within ${seconds}s`);
    this.name = 'FirstChunkTimeoutError';
  }
}

/**
 * Raised when the stream ended "successfully" but the final step carried no
 * answer text — typically a model that announced a next step after its tool
 * results and then returned nothing. Without this the turn settled as `done`
 * and the chat just silently stopped.
 */
export class EmptyResponseError extends Error {
  constructor() {
    super('The model finished without producing an answer');
    this.name = 'EmptyResponseError';
  }
}

/** Raised when the backend cut the final step off at its output-token limit. */
export class TruncatedResponseError extends Error {
  constructor() {
    super('The model hit its output limit before finishing');
    this.name = 'TruncatedResponseError';
  }
}

/**
 * Guards a finished turn's last step: a clean finish with answer text passes;
 * a length cut-off or a non-tool-call step with no text throws so
 * the turn settles as a failure instead of a silent success. Provider-agnostic
 * — it only looks at the SDK's normalized `finishReason` and text.
 */
export const assertUsableFinalStep = (step: { finishReason: string; text: string }): void => {
  if (step.finishReason === 'length') throw new TruncatedResponseError();
  // `tool-calls` here means the step-count backstop cut the loop while the
  // model still wanted tools — a deliberate, pinned `done` (see the limit
  // tests in `ipc.registry.test.ts`), not a model that silently gave up.
  if (step.finishReason !== 'tool-calls' && step.text.trim() === '') throw new EmptyResponseError();
};

/** Raised when there is nothing to send. */
export class EmptyMessagesError extends Error {
  constructor() {
    super('Empty messages array');
    this.name = 'EmptyMessagesError';
  }
}

/** Raised when a request is built with no model selected — never guess one. */
export class NoModelSelectedError extends Error {
  constructor() {
    super('No model selected');
    this.name = 'NoModelSelectedError';
  }
}

const STATUS_KINDS: Record<number, GenerationErrorKind> = {
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not-found',
  429: 'rate-limited',
};

const isAbort = (error: unknown): boolean =>
  (error instanceof DOMException && error.name === 'AbortError') ||
  (error instanceof Error && error.name === 'AbortError');

/**
 * Classify a thrown error into the wire shape the renderer renders. This is
 * the SOLE owner of the error → kind mapping (mirroring `ai:testConnection`,
 * which owns HTTP-status → `EndpointErrorKind`). The renderer only formats a
 * received kind.
 *
 * `raw` is diagnostic only — logged, never displayed — so no credential can
 * reach the UI through it.
 */
export const toStreamError = (error: unknown): { kind: GenerationErrorKind; status?: number; raw: string } => {
  const raw = error instanceof Error ? error.message : String(error);

  if (isAbort(error)) return { kind: 'aborted', raw };
  if (error instanceof StreamHttpError) {
    return { kind: STATUS_KINDS[error.status] ?? 'other', status: error.status, raw };
  }
  // The streaming path's HTTP errors now surface through `ai` SDK providers
  // as `APICallError` rather than a raw non-OK `Response`.
  if (APICallError.isInstance(error)) {
    const kind = error.statusCode !== undefined ? (STATUS_KINDS[error.statusCode] ?? 'other') : 'other';
    return { kind, status: error.statusCode, raw };
  }
  if (error instanceof FirstChunkTimeoutError) return { kind: 'timeout', raw };
  if (error instanceof NoResponseBodyError) return { kind: 'no-response', raw };
  if (error instanceof EmptyResponseError) return { kind: 'empty-response', raw };
  if (error instanceof TruncatedResponseError) return { kind: 'truncated', raw };
  if (error instanceof EmptyMessagesError) return { kind: 'empty-messages', raw };
  if (error instanceof NoModelSelectedError) return { kind: 'no-model', raw };

  // Everything else that reaches here is a transport failure: the timeout
  // rejection from fetchWithTimeout, or undici's opaque `fetch failed`.
  if (/not reachable|fetch failed|ECONNREFUSED|ENOTFOUND/i.test(raw)) return { kind: 'unreachable', raw };

  return { kind: 'other', raw };
};

/** Provider error bodies can be large; the head is what explains the failure. */
const MAX_LOGGED_BODY = 2000;
const MAX_CAUSE_DEPTH = 3;

/**
 * Structured, log-safe description of a thrown error: name, message, stack
 * and — when present — the HTTP details an `APICallError` carries (status,
 * URL, response body) plus the `cause` chain (undici's `fetch failed` hides
 * the real reason, e.g. `ECONNRESET`, there). Winston drops a bare string
 * passed as meta, so the stream-failure log passes this object instead.
 * Redaction still runs over it in the logger.
 */
export const describeError = (error: unknown, depth = 0): Record<string, unknown> => {
  if (!(error instanceof Error)) return { value: String(error) };
  const described: Record<string, unknown> = {
    name: error.name,
    message: error.message,
    stack: error.stack,
  };
  const code = (error as { code?: unknown }).code;
  if (code !== undefined) described.code = code;
  if (APICallError.isInstance(error)) {
    described.statusCode = error.statusCode;
    described.url = error.url;
    if (typeof error.responseBody === 'string') {
      described.responseBody = error.responseBody.slice(0, MAX_LOGGED_BODY);
    }
  }
  const cause = (error as { cause?: unknown }).cause;
  if (cause !== undefined && depth < MAX_CAUSE_DEPTH) {
    described.cause = describeError(cause, depth + 1);
  }
  return described;
};
