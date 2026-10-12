import type { GenerationErrorKind, StreamEnvelope } from './stream.js';
import type { ArtifactEvent } from './types.js';

/**
 * One assistant turn, modelled as an ordered list of blocks.
 *
 * This replaces the flat `streamingText` + `isThinking` + `isLoading` +
 * `toolCalls` + `artifacts` + `streamError` fields that used to run in
 * parallel and had to be kept in sync by hand at every call site. Everything
 * about a turn now lives in one record, and the whole state machine is this
 * one pure function — no store, no IPC, no React — so it can be tested as a
 * table of (events in) → (blocks out).
 */

export type TurnBlock =
  | { kind: 'text'; round: number; text: string }
  | {
      kind: 'tool';
      round: number;
      callId: string;
      toolName: string;
      serverName: string;
      status: 'calling' | 'done' | 'error' | 'limited';
      result?: string;
      error?: string;
    };

/** A `TurnBlock` of kind 'tool' — what the chips render. */
export type ToolBlock = Extract<TurnBlock, { kind: 'tool' }>;

/**
 * A tool call that ran OUTSIDE the stream (`files:prepare` MCP extraction) —
 * the renderer seeds it into the turn up front and hands it to the main
 * process with the stream request, so it is persisted with the answer.
 */
export type PreparedTool = Omit<ToolBlock, 'kind' | 'round'>;

/**
 * What the tool-call chip components actually need — `ToolBlock` minus its
 * live-only `kind`/`round`. A persisted `MessageToolCall` (`types/index.ts`)
 * has the same field names, so it satisfies this type structurally with no
 * conversion, letting `MessageBubble` reuse `ToolCallChip`/`ToolCallList`
 * built for the live turn.
 */
export type ToolCallDisplay = Pick<ToolBlock, 'callId' | 'toolName' | 'serverName' | 'status' | 'result' | 'error'>;

export type TurnStatus =
  /** MCP attachment extraction (`files:prepare`) is running. */
  | 'preparing'
  /** The request is out; nothing has come back yet. */
  | 'pending'
  | 'thinking'
  | 'streaming'
  | 'done'
  | 'error'
  | 'aborted';

export interface TurnState {
  turnId: string;
  sessionId: string;
  status: TurnStatus;
  blocks: TurnBlock[];
  artifacts: ArtifactEvent[];
  /** The model the backend actually served, from the `done` event. */
  model?: string;
  startedAt: number;
  error?: { kind: GenerationErrorKind; status?: number };
}

/** Terminal statuses — the turn is over and the settle path has work to do. */
const SETTLED: ReadonlySet<TurnStatus> = new Set<TurnStatus>(['done', 'error', 'aborted']);

export const isTurnSettled = (turn: TurnState | undefined): boolean =>
  turn !== undefined && SETTLED.has(turn.status);

/** True while the turn still occupies the answer bubble. */
export const isTurnActive = (turn: TurnState | undefined): boolean =>
  turn !== undefined && !SETTLED.has(turn.status);

export const createTurn = (
  sessionId: string,
  turnId: string,
  status: TurnStatus = 'pending',
  now: number = Date.now(),
): TurnState => ({
  turnId,
  sessionId,
  status,
  blocks: [],
  artifacts: [],
  startedAt: now,
});

/** Appends text to the round's open text block, or opens one. */
const appendText = (blocks: TurnBlock[], round: number, text: string): TurnBlock[] => {
  const last = blocks[blocks.length - 1];
  if (last && last.kind === 'text' && last.round === round) {
    return [...blocks.slice(0, -1), { ...last, text: last.text + text }];
  }
  return [...blocks, { kind: 'text', round, text }];
};

/**
 * Drops the round's open text block.
 *
 * A round that asks for a tool was the model thinking out loud ("let me check
 * that…"); the user asked not to see it. It cannot be withheld upstream — a
 * round is not classifiable until it ends, and buffering it would also
 * withhold the FINAL round, which is the entire answer. So it streams live
 * and is retracted here, the moment the round reveals itself.
 *
 * Only the FIRST tool-call of a round retracts anything: afterwards the last
 * block is a tool block, so this is a no-op.
 */
/**
 * Replace every text block with one block holding `text`, keeping the tool
 * blocks untouched. Used to let the main process's own assembly of the answer
 * win at `done` — see the `done` case.
 */
const withAnswerText = (blocks: TurnBlock[], round: number, text: string): TurnBlock[] => [
  ...blocks.filter((b) => b.kind !== 'text'),
  { kind: 'text', round, text },
];

const dropOpenText = (blocks: TurnBlock[], round: number): TurnBlock[] => {
  const last = blocks[blocks.length - 1];
  return last && last.kind === 'text' && last.round === round ? blocks.slice(0, -1) : blocks;
};

/**
 * Applies one stream event to a turn. Pure: returns a new `TurnState`, or the
 * same reference when the event changes nothing.
 *
 * Envelopes from a different turn are the caller's problem to filter — the
 * store drops them before getting here.
 */
export const applyStreamEvent = (turn: TurnState, envelope: StreamEnvelope): TurnState => {
  const { event, round } = envelope;

  switch (event.type) {
    case 'thinking-start':
      return { ...turn, status: 'thinking' };

    case 'thinking-end':
      return { ...turn, status: 'streaming' };

    case 'text-delta':
      return { ...turn, status: 'streaming', blocks: appendText(turn.blocks, round, event.text) };

    case 'tool-call':
      return {
        ...turn,
        status: 'streaming',
        blocks: [
          ...dropOpenText(turn.blocks, round),
          {
            kind: 'tool',
            round,
            callId: event.callId,
            toolName: event.toolName,
            serverName: event.serverName,
            status: 'calling',
          },
        ],
      };

    case 'tool-result':
      return {
        ...turn,
        blocks: turn.blocks.map((b) =>
          b.kind === 'tool' && b.callId === event.callId
            ? { ...b, status: event.status, result: event.result, error: event.error }
            : b,
        ),
      };

    case 'artifact': {
      if (turn.artifacts.some((a) => a.path === event.path)) return turn;
      const artifact: ArtifactEvent = {
        sessionId: envelope.sessionId,
        filename: event.filename,
        mimeType: event.mimeType,
        size: event.size,
        path: event.path,
      };
      return { ...turn, artifacts: [...turn.artifacts, artifact] };
    }

    case 'done': {
      // `content` is the answer as the MAIN process assembled it, and it wins.
      // Normally it equals the deltas already applied, but the two are built
      // by different rules — the main process drops a whole round's text once
      // that round turns out to have tool calls (`ai.ts`), while the reducer
      // can only retract the text block still open when the first `tool-call`
      // lands. Text a provider emits AFTER a tool-call delta in the same round
      // would otherwise survive here and be persisted as part of the answer,
      // while `done.content` excludes it: two sources of truth for one string.
      // Replacing the text blocks settles it by construction, and costs
      // nothing visually — the bubble renders `answerText`, not the blocks in
      // order, so the tool chips keep their place.
      //
      // An EMPTY `content` never wipes what was streamed: a producer that only
      // signals completion must not erase the deltas the user watched arrive.
      const blocks = event.content ? withAnswerText(turn.blocks, round, event.content) : turn.blocks;
      return { ...turn, status: 'done', model: event.model ?? turn.model, blocks };
    }

    case 'error':
      return { ...turn, status: 'error', error: { kind: event.kind, status: event.status } };

    default:
      return turn;
  }
};

/**
 * The text to show and persist: every surviving text block joined.
 *
 * Intermediate rounds' text is already gone (retracted by `dropOpenText`), so
 * after any tool round this is exactly the final round's answer — the same
 * content the main process puts in `done.content`.
 */
export const answerText = (turn: TurnState): string =>
  turn.blocks.reduce((acc, b) => (b.kind === 'text' ? acc + b.text : acc), '');

/** The tool blocks, for the chips rendered inside the turn bubble. */
export const toolBlocks = (turn: TurnState): ToolBlock[] =>
  turn.blocks.filter((b): b is ToolBlock => b.kind === 'tool');

/**
 * Seeds tool blocks produced OUTSIDE the stream — `files:prepare` runs MCP
 * extraction before the request opens, so those calls never pass through the
 * agentic loop. They are the same kind of block, just added up front.
 */
export const withPreparedTools = (
  turn: TurnState,
  prepared: PreparedTool[],
): TurnState =>
  prepared.length === 0
    ? turn
    : { ...turn, blocks: [...prepared.map((p) => ({ kind: 'tool' as const, round: -1, ...p })), ...turn.blocks] };
