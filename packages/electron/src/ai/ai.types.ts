import type { StreamEvent } from '@lrd-chat/shared/stream';

/**
 * Shared shapes with no single natural home among `ai.ts`/`ai.mcp.tools.ts`/
 * `ai.completion.ts` — breaks what used to be a cycle (`ai.ts` defined
 * `StreamEmit`, `ai.mcp.tools.ts` imported it back from `ai.ts`).
 */

/** Emits one `StreamEvent` for a session/turn/round onto the single channel. */
export type StreamEmit = (event: StreamEvent) => void;

/**
 * In-flight generation turns, keyed by session.
 *
 * Registered for the WHOLE turn (not per round): the agentic loop spends most
 * of its wall time inside `mcpManager.callTool`, between rounds, and an entry
 * scoped to a single round leaves `ai:abortStream` with nothing to abort
 * exactly there — Stop would look like it worked while the main process
 * quietly finished the turn.
 */
export interface ActiveTurn {
  turnId: string;
  controller: AbortController;
}

/**
 * A minimal structural stand-in for the `ai` SDK's own (unexported)
 * `ProviderOptions` type (`Record<string, JSONObject>`). An explicit return
 * type is required here — without one, TS infers a "weak" union across this
 * function's branches (each missing key typed as `?: undefined`), which
 * fails the SDK's index-signature type at the `streamText` call site.
 */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type ReasoningProviderOptions = Record<string, Record<string, JsonValue>>;
