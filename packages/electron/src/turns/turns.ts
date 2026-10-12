import type { StreamEnvelope } from '@lrd-chat/shared/stream';
import { applyStreamEvent, createTurn, withPreparedTools, type PreparedTool, type TurnState } from '@lrd-chat/shared/turn';
import { runStreamTurn, abortAllTurns, type StreamTurnParams } from '../ai/ai.js';
import { createLogger } from '../logging/logging.js';
import { persistSettledTurn } from './turns.persist.js';
import { runPostTurnWork } from './turns.post.js';

const log = createLogger('turns');

export interface RunTurnParams extends StreamTurnParams {
  /** Tool calls that ran before the stream opened (`files:prepare`) — persisted with the answer. */
  preparedTools?: PreparedTool[];
}

/** Turns still executing or settling — what `settleAllTurns` waits on. */
const inFlight = new Set<Promise<void>>();


const executeTurn = async (params: RunTurnParams, send: (envelope: StreamEnvelope) => void): Promise<void> => {
  const { sessionId, turnId, preparedTools } = params;
  // The main process reduces the same envelopes it forwards, with the same
  // pure reducer the renderer uses — so what it persists is exactly what the
  // user watched stream in.
  let turn: TurnState = withPreparedTools(createTurn(sessionId, turnId), preparedTools ?? []);
  const tap = (envelope: StreamEnvelope): void => {
    turn = applyStreamEvent(turn, envelope);
    send(envelope);
  };
  const settledEvent = (status: 'done' | 'error' | 'aborted'): StreamEnvelope => ({
    sessionId,
    turnId,
    round: 0,
    event: { type: 'settled', status },
  });

  try {
    await runStreamTurn(params, tap);
  } catch (error) {
    // Backstop: an error that escaped `runStreamTurn`'s OWN try/catch (e.g.
    // the settings read at the top of the turn) must still settle the turn
    // with a single error event — the renderer must never sit on
    // "Generating…". `runStreamTurn` already logs and emits for the failures
    // it catches itself, so this fires only for the ones it does NOT.
    const raw = error instanceof Error ? error.message : String(error);
    log.error('AI stream handler error:', raw);
    tap({ sessionId, turnId, round: 0, event: { type: 'error', kind: 'other', raw } });
  }

  // `runStreamTurn` returns without a terminal event when the turn was
  // aborted (Stop, quit, supersede) — that is the whole definition of aborted.
  const status = turn.status === 'done' || turn.status === 'error' ? turn.status : 'aborted';
  turn = { ...turn, status };

  persistSettledTurn(turn);
  // After persistence committed: the renderer may now prime its cache and
  // drop the live bubble.
  send(settledEvent(status));

  if (status === 'done') {
    void runPostTurnWork(sessionId, (event) => send({ sessionId, turnId, round: 0, event }));
  }
};

/**
 * Runs one turn end to end — stream, persist the outcome, tell the renderer
 * it settled, then (on success) title and classify. Resolves when the turn
 * has settled; never rejects. `send` is the IPC sink and must tolerate a
 * destroyed window (the turn keeps going and persists regardless).
 */
export const runTurn = (params: RunTurnParams, send: (envelope: StreamEnvelope) => void): Promise<void> => {
  const run: Promise<void> = executeTurn(params, send)
    .catch((error: unknown) => {
      log.error('Turn settlement failed:', error);
    })
    .finally(() => inFlight.delete(run));
  inFlight.add(run);
  return run;
};

/**
 * Quit path: aborts EVERY in-flight turn and waits for each to persist its
 * partial answer + stop marker. The caller bounds the wait.
 */
export const settleAllTurns = async (): Promise<void> => {
  abortAllTurns();
  await Promise.allSettled([...inFlight]);
};
