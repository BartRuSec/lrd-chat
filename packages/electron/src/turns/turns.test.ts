import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { StreamEnvelope } from '@lrd-chat/shared/stream';
import type { TurnState } from '@lrd-chat/shared/turn';

const m = vi.hoisted(() => ({
  runStreamTurn: vi.fn(),
  abortAllTurns: vi.fn(),
  persistSettledTurn: vi.fn(),
  runPostTurnWork: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('../ai/ai.js', () => ({ runStreamTurn: m.runStreamTurn, abortAllTurns: m.abortAllTurns }));
vi.mock('./turns.persist.js', () => ({ persistSettledTurn: m.persistSettledTurn }));
vi.mock('./turns.post.js', () => ({ runPostTurnWork: m.runPostTurnWork }));
vi.mock('../logging/logging.js', () => ({
  createLogger: vi.fn(() => ({ error: m.logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() })),
}));

import { runTurn, settleAllTurns, getActiveTurns, TURN_EVENTS } from './turns.js';

type Script = (send: (envelope: StreamEnvelope) => void) => Promise<void> | void;

const env = (event: StreamEnvelope['event'], round = 0): StreamEnvelope => ({ sessionId: 's1', turnId: 't1', round, event });
const params = { sessionId: 's1', turnId: 't1', messages: [{ role: 'user' as const, content: 'hi' }] };

/** Makes `runStreamTurn` emit the given envelopes, then return. */
const scripted = (...envelopes: StreamEnvelope[]): Script => (send) => {
  for (const e of envelopes) send(e);
};

beforeEach(() => {
  vi.clearAllMocks();
});

const run = async (script: Script, extra: Partial<typeof params> & { preparedTools?: never[] } = {}) => {
  m.runStreamTurn.mockImplementation((_p: unknown, send: (e: StreamEnvelope) => void) => script(send));
  const sent: StreamEnvelope[] = [];
  await runTurn({ ...params, ...extra }, (e) => sent.push(e));
  return sent;
};

const persisted = (): TurnState => m.persistSettledTurn.mock.calls[0][0] as TurnState;

describe('runTurn — settlement', () => {
  it('a completed turn: forwards the stream, persists it as done, then announces settled LAST', async () => {
    const sent = await run(scripted(
      env({ type: 'text-delta', text: 'Hi' }),
      env({ type: 'done', content: 'Hi', model: 'm1' }),
    ));

    expect(persisted()).toMatchObject({ status: 'done', model: 'm1' });
    expect(sent.map((e) => e.event.type)).toEqual(['text-delta', 'done', 'settled']);
    expect(sent[sent.length - 1].event).toEqual({ type: 'settled', status: 'done' });
  });

  it('persistence happens before the settled announcement', async () => {
    const order: string[] = [];
    m.persistSettledTurn.mockImplementation(() => order.push('persist'));
    m.runStreamTurn.mockImplementation((_p: unknown, send: (e: StreamEnvelope) => void) => {
      send(env({ type: 'done', content: '' }));
    });
    await runTurn(params, (e) => {
      if (e.event.type === 'settled') order.push('settled');
    });
    expect(order).toEqual(['persist', 'settled']);
  });

  it('a failed turn settles as error and is not titled', async () => {
    const sent = await run(scripted(env({ type: 'error', kind: 'unreachable', raw: 'x' })));

    expect(persisted().status).toBe('error');
    expect(sent[sent.length - 1].event).toEqual({ type: 'settled', status: 'error' });
    expect(m.runPostTurnWork).not.toHaveBeenCalled();
  });

  it('a turn that ends without done/error is an abort (Stop, quit, supersede)', async () => {
    const sent = await run(scripted(env({ type: 'text-delta', text: 'Partial' })));

    expect(persisted().status).toBe('aborted');
    expect(sent[sent.length - 1].event).toEqual({ type: 'settled', status: 'aborted' });
    expect(m.runPostTurnWork).not.toHaveBeenCalled();
  });

  it('runs post-turn work only after a successful turn, with a sink onto the same turn', async () => {
    const sent = await run(scripted(env({ type: 'done', content: 'ok' })));

    expect(m.runPostTurnWork).toHaveBeenCalledWith('s1', expect.any(Function));
    const emit = m.runPostTurnWork.mock.calls[0][1] as (e: { type: 'session-categorized'; categoryId: string }) => void;
    emit({ type: 'session-categorized', categoryId: 'c1' });
    expect(sent[sent.length - 1]).toMatchObject({ sessionId: 's1', turnId: 't1', event: { type: 'session-categorized', categoryId: 'c1' } });
  });

  it('seeds tool chips that ran before the stream, so they are persisted with the answer', async () => {
    const prepared = [{ callId: 'p1', toolName: 'Extract', serverName: 'Tika', status: 'done' as const }];
    m.runStreamTurn.mockImplementation((_p: unknown, send: (e: StreamEnvelope) => void) => send(env({ type: 'done', content: 'x' })));
    await runTurn({ ...params, preparedTools: prepared }, () => {});

    expect(persisted().blocks).toContainEqual(expect.objectContaining({ kind: 'tool', callId: 'p1', serverName: 'Tika' }));
  });

  it('an error escaping runStreamTurn settles with a single error event (the backstop)', async () => {
    m.runStreamTurn.mockRejectedValue(new Error('settings store is wedged'));
    const sent: StreamEnvelope[] = [];
    await runTurn(params, (e) => sent.push(e));

    expect(sent.map((e) => e.event.type)).toEqual(['error', 'settled']);
    expect(sent[0].event).toMatchObject({ type: 'error', kind: 'other', raw: 'settings store is wedged' });
    expect(persisted().status).toBe('error');
    expect(m.logError).toHaveBeenCalledWith('AI stream handler error:', 'settings store is wedged');
  });

  it('never rejects, even when persistence throws', async () => {
    m.persistSettledTurn.mockImplementation(() => {
      throw new Error('boom');
    });
    m.runStreamTurn.mockImplementation((_p: unknown, send: (e: StreamEnvelope) => void) => send(env({ type: 'done', content: 'x' })));
    await expect(runTurn(params, () => {})).resolves.toBeUndefined();
  });

  it('keeps going when the sink drops events (a closed window)', async () => {
    m.runStreamTurn.mockImplementation((_p: unknown, send: (e: StreamEnvelope) => void) => {
      send(env({ type: 'text-delta', text: 'Hi' }));
      send(env({ type: 'done', content: 'Hi' }));
    });
    await runTurn(params, () => {}); // sink ignores everything
    expect(persisted()).toMatchObject({ status: 'done' });
  });
});

describe('settleAllTurns — the quit path', () => {
  it('aborts every turn and waits for each to persist before resolving', async () => {
    let release: () => void = () => {};
    const aborted = new Promise<void>((resolve) => {
      release = resolve;
    });
    m.runStreamTurn.mockImplementation(() => aborted); // a turn that only ends when aborted
    m.abortAllTurns.mockImplementation(() => release());

    const running = runTurn(params, () => {});
    await settleAllTurns();

    expect(m.abortAllTurns).toHaveBeenCalledTimes(1);
    expect(m.persistSettledTurn).toHaveBeenCalledTimes(1);
    expect(persisted().status).toBe('aborted');
    await running;
  });

  it('resolves immediately when nothing is in flight', async () => {
    await expect(settleAllTurns()).resolves.toBeUndefined();
    expect(m.abortAllTurns).toHaveBeenCalledTimes(1);
  });
});

describe('getActiveTurns — what a (re)opened window rehydrates from', () => {
  it('snapshots a running turn with its reduced state so far, and drops it once settled', async () => {
    let finish: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    m.runStreamTurn.mockImplementation(async (_p: unknown, send: (e: StreamEnvelope) => void) => {
      send(env({ type: 'text-delta', text: 'So far' }));
      await gate;
      send(env({ type: 'done', content: 'So far, done' }));
    });

    const running = runTurn(params, () => {});
    await vi.waitFor(() => expect(getActiveTurns()).toHaveLength(1));
    expect(getActiveTurns()[0]).toMatchObject({ sessionId: 's1', turnId: 't1', status: 'streaming' });
    expect(getActiveTurns()[0].blocks).toEqual([expect.objectContaining({ kind: 'text', text: 'So far' })]);

    finish();
    await running;
    expect(getActiveTurns()).toEqual([]);
  });

  it('lists concurrent sessions oldest first', async () => {
    const gates: Array<() => void> = [];
    m.runStreamTurn.mockImplementation(
      () => new Promise<void>((resolve) => {
        gates.push(resolve);
      }),
    );
    const a = runTurn({ ...params, sessionId: 'a', turnId: 'ta' }, () => {});
    await new Promise((r) => setTimeout(r, 5));
    const b = runTurn({ ...params, sessionId: 'b', turnId: 'tb' }, () => {});

    expect(getActiveTurns().map((t) => t.sessionId)).toEqual(['a', 'b']);
    gates.forEach((g) => g());
    await Promise.all([a, b]);
    expect(getActiveTurns()).toEqual([]);
  });

  it('is exposed on the turns:getActive channel', () => {
    expect(TURN_EVENTS).toEqual([expect.objectContaining({ channel: 'turns:getActive', handler: getActiveTurns })]);
  });
});
