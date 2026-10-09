import { describe, it, expect } from 'vitest';
import type { StreamEnvelope, StreamEvent } from '@lrd-chat/shared/stream';
import {
  answerText,
  applyStreamEvent,
  createTurn,
  isTurnActive,
  isTurnSettled,
  toolBlocks,
  withPreparedTools,
  type TurnState,
} from './turnReducer';

const SESSION = 's1';
const TURN = 't1';

/** Feeds a sequence of (round, event) pairs through the reducer. */
const run = (steps: Array<[number, StreamEvent]>, from?: TurnState): TurnState =>
  steps.reduce<TurnState>(
    (turn, [round, event]) =>
      applyStreamEvent(turn, { sessionId: SESSION, turnId: TURN, round, event } as StreamEnvelope),
    from ?? createTurn(SESSION, TURN, 'pending', 0),
  );

const text = (t: string): StreamEvent => ({ type: 'text-delta', text: t });
const call = (callId: string): StreamEvent => ({
  type: 'tool-call',
  callId,
  toolName: 'srv__tool',
  serverName: 'Srv',
});

describe('turnReducer', () => {
  describe('status transitions', () => {
    it('thinking-start → thinking, thinking-end → streaming', () => {
      expect(run([[0, { type: 'thinking-start' }]]).status).toBe('thinking');
      expect(run([[0, { type: 'thinking-start' }], [0, { type: 'thinking-end' }]]).status).toBe('streaming');
    });

    it('a text delta alone moves the turn to streaming', () => {
      expect(run([[0, text('hi')]]).status).toBe('streaming');
    });

    it('done and error are terminal; everything before them is active', () => {
      const streaming = run([[0, text('hi')]]);
      expect(isTurnActive(streaming)).toBe(true);
      expect(isTurnSettled(streaming)).toBe(false);

      const done = run([[0, { type: 'done', content: 'hi', model: 'm-1' }]], streaming);
      expect(done.status).toBe('done');
      expect(done.model).toBe('m-1');
      expect(isTurnSettled(done)).toBe(true);
      expect(isTurnActive(done)).toBe(false);

      const failed = run([[0, { type: 'error', kind: 'unauthorized', status: 401, raw: 'boom' }]], streaming);
      expect(failed.status).toBe('error');
      expect(failed.error).toEqual({ kind: 'unauthorized', status: 401 });
      expect(isTurnSettled(failed)).toBe(true);
    });
  });

  describe('text blocks', () => {
    it('appends consecutive deltas of one round into a single block', () => {
      const turn = run([[0, text('Hel')], [0, text('lo')], [0, text(' world')]]);
      expect(turn.blocks).toEqual([{ kind: 'text', round: 0, text: 'Hello world' }]);
      expect(answerText(turn)).toBe('Hello world');
    });

    it('seeds the answer from done.content when no delta ever arrived', () => {
      // Some backends report only the finished answer.
      const turn = run([[0, { type: 'done', content: 'All at once', model: 'm-1' }]]);
      expect(answerText(turn)).toBe('All at once');
    });

    it('does not duplicate the answer when done.content repeats the deltas', () => {
      const turn = run([[0, text('Hello')], [0, { type: 'done', content: 'Hello' }]]);
      expect(answerText(turn)).toBe('Hello');
    });

    it('opens a new block when the round changes', () => {
      const turn = run([[0, text('a')], [1, text('b')]]);
      expect(turn.blocks).toHaveLength(2);
      expect(answerText(turn)).toBe('ab');
    });
  });

  describe('preamble retraction', () => {
    // The whole point of streaming every round live: a round cannot be
    // classified until it ends, so the narration streams and is retracted.
    it("drops the round's text when that round turns out to call a tool", () => {
      const turn = run([
        [0, text('Let me check that file…')],
        [0, call('c1')],
      ]);
      expect(turn.blocks).toEqual([
        { kind: 'tool', round: 0, callId: 'c1', toolName: 'srv__tool', serverName: 'Srv', status: 'calling' },
      ]);
      expect(answerText(turn)).toBe('');
    });

    it('retracts only once — a second tool call in the same round drops nothing', () => {
      const turn = run([[0, text('narration')], [0, call('c1')], [0, call('c2')]]);
      expect(toolBlocks(turn).map((b) => b.callId)).toEqual(['c1', 'c2']);
      expect(answerText(turn)).toBe('');
    });

    it('keeps the final round: preamble goes, the answer stays', () => {
      const turn = run([
        [0, text('I will look it up.')],
        [0, call('c1')],
        [0, { type: 'tool-result', callId: 'c1', toolName: 'srv__tool', serverName: 'Srv', status: 'done', result: '42' }],
        [1, text('The answer is 42.')],
        [1, { type: 'done', content: 'The answer is 42.', model: 'm-1' }],
      ]);
      expect(answerText(turn)).toBe('The answer is 42.');
      expect(toolBlocks(turn)).toHaveLength(1);
    });

    it("does not touch an earlier round's text when a later round calls a tool", () => {
      const turn = run([[0, text('kept')], [1, call('c1')]]);
      expect(answerText(turn)).toBe('kept');
    });

    // Retraction only reaches the text block still open when the tool call
    // lands. Text a provider emits AFTER that, in the same round, survives
    // here — but the main process drops the whole round from `done.content`.
    // `done` is what gets persisted, so `done` wins.
    it('lets done.content override text that slipped past the retraction', () => {
      const turn = run([
        [0, text('narration')],
        [0, call('c1')],
        [0, text('more narration')],
        [1, text('The answer is 42.')],
        [1, { type: 'done', content: 'The answer is 42.' }],
      ]);
      expect(answerText(turn)).toBe('The answer is 42.');
      expect(toolBlocks(turn).map((b) => b.callId)).toEqual(['c1']);
    });

    it('an empty done.content never wipes what was streamed', () => {
      const turn = run([[0, text('streamed')], [0, { type: 'done', content: '' }]]);
      expect(answerText(turn)).toBe('streamed');
    });
  });

  describe('tool results', () => {
    it('settles the matching call and leaves the others alone', () => {
      const turn = run([
        [0, call('c1')],
        [0, call('c2')],
        [0, { type: 'tool-result', callId: 'c2', toolName: 'srv__tool', serverName: 'Srv', status: 'error', error: 'nope' }],
      ]);
      const [first, second] = toolBlocks(turn);
      expect(first.status).toBe('calling');
      expect(second).toMatchObject({ status: 'error', error: 'nope' });
    });
  });

  describe('artifacts', () => {
    const artifact: StreamEvent = { type: 'artifact', filename: 'out.pdf', mimeType: 'application/pdf', size: 12, path: '/tmp/out.pdf' };

    it('records one per path and ignores duplicates', () => {
      const turn = run([[0, artifact], [0, artifact]]);
      expect(turn.artifacts).toEqual([
        { sessionId: SESSION, filename: 'out.pdf', mimeType: 'application/pdf', size: 12, path: '/tmp/out.pdf' },
      ]);
    });

    it('returns the same reference when nothing changed (no needless re-render)', () => {
      const once = run([[0, artifact]]);
      expect(run([[0, artifact]], once)).toBe(once);
    });
  });

  describe('withPreparedTools', () => {
    // files:prepare runs MCP extraction BEFORE the stream opens, so those
    // calls never pass through the agentic loop.
    it('prepends pre-stream tool chips', () => {
      const turn = withPreparedTools(createTurn(SESSION, TURN, 'preparing', 0), [
        { callId: 'prepare-a1', toolName: 'tika__extract', serverName: 'Tika', status: 'done', result: 'text' },
      ]);
      expect(toolBlocks(turn)).toHaveLength(1);
      expect(turn.blocks[0]).toMatchObject({ kind: 'tool', callId: 'prepare-a1' });
    });

    it('is a no-op for an empty list', () => {
      const turn = createTurn(SESSION, TURN, 'preparing', 0);
      expect(withPreparedTools(turn, [])).toBe(turn);
    });
  });
});
