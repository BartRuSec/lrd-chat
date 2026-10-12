import { describe, it, expect, vi, beforeEach } from 'vitest';
import { STOPPED_MARKER, FAILED_MARKER } from '@lrd-chat/shared/constants';
import { applyStreamEvent, createTurn, withPreparedTools, type TurnState } from '@lrd-chat/shared/turn';
import type { StreamEvent } from '@lrd-chat/shared/stream';

const { mockAddMessage, mockGetSession, mockNotifyChanged, mockSettings } = vi.hoisted(() => ({
  mockAddMessage: vi.fn(),
  mockGetSession: vi.fn(),
  mockNotifyChanged: vi.fn(),
  mockSettings: { selectedModel: 'configured-model' },
}));

vi.mock('../messages/messages.js', () => ({ addMessage: mockAddMessage }));
vi.mock('../sessions/sessions.js', () => ({ getSession: mockGetSession }));
vi.mock('../settings/settings.js', () => ({ getSettings: () => mockSettings }));
vi.mock('../notify/notify.js', () => ({ notifier: { notifyChanged: mockNotifyChanged } }));
vi.mock('../logging/logging.js', () => ({
  createLogger: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })),
}));

import { persistSettledTurn } from './turns.persist.js';

/** Reduces `events` onto a fresh turn, then forces the settled status. */
const settled = (status: TurnState['status'], events: Array<{ event: StreamEvent; round?: number }> = []): TurnState => {
  let turn = createTurn('s1', 't1');
  for (const { event, round } of events) {
    turn = applyStreamEvent(turn, { sessionId: 's1', turnId: 't1', round: round ?? 0, event });
  }
  return { ...turn, status };
};

const text = (t: string): { event: StreamEvent } => ({ event: { type: 'text-delta', text: t } });
const toolCall = (callId: string): { event: StreamEvent } => ({
  event: { type: 'tool-call', callId, toolName: 'srv__echo', serverName: 'Echo' },
});

const written = () => mockAddMessage.mock.calls.map((c) => c[0]);
const assistantRows = () => written().filter((m) => m.role === 'assistant');
const systemRows = () => written().filter((m) => m.role === 'system');

beforeEach(() => {
  vi.clearAllMocks();
  mockGetSession.mockReturnValue({ id: 's1', name: 'Chat' });
  mockSettings.selectedModel = 'configured-model';
});

describe('persistSettledTurn — the persistence policy table', () => {
  it('done: one assistant row with the served model, no marker', () => {
    persistSettledTurn(settled('done', [text('Hello'), { event: { type: 'done', content: 'Hello', model: 'served-model' } }]));

    expect(assistantRows()).toHaveLength(1);
    expect(assistantRows()[0]).toMatchObject({ sessionId: 's1', role: 'assistant', content: 'Hello', model: 'served-model' });
    expect(systemRows()).toHaveLength(0);
    expect(mockNotifyChanged).toHaveBeenCalledWith('messages', 's1');
  });

  it('done with a backend that reported no model: stays unlabelled (no guess)', () => {
    persistSettledTurn(settled('done', [text('Hello'), { event: { type: 'done', content: 'Hello' } }]));
    expect(assistantRows()[0].model).toBeUndefined();
  });

  it('aborted with partial text: partial row labelled with the configured model + stopped marker', () => {
    persistSettledTurn(settled('aborted', [text('Partial')]));

    expect(assistantRows()).toHaveLength(1);
    expect(assistantRows()[0]).toMatchObject({ content: 'Partial', model: 'configured-model' });
    expect(systemRows()).toHaveLength(1);
    expect(systemRows()[0].content).toBe(STOPPED_MARKER);
  });

  it('aborted without a configured model: the partial row carries no model', () => {
    mockSettings.selectedModel = '';
    persistSettledTurn(settled('aborted', [text('Partial')]));
    expect(assistantRows()[0].model).toBeUndefined();
  });

  it('aborted with no text and no tools: only the stopped marker', () => {
    persistSettledTurn(settled('aborted'));
    expect(assistantRows()).toHaveLength(0);
    expect(systemRows().map((m) => m.content)).toEqual([STOPPED_MARKER]);
  });

  it('error with no text: only the short failed marker (the detail is the renderer toast)', () => {
    persistSettledTurn(settled('error', [{ event: { type: 'error', kind: 'unauthorized', status: 401, raw: 'x' } }]));
    expect(assistantRows()).toHaveLength(0);
    expect(systemRows().map((m) => m.content)).toEqual([FAILED_MARKER]);
  });

  it('error with partial text: keeps the partial answer + failed marker', () => {
    persistSettledTurn(settled('error', [text('Half an ans'), { event: { type: 'error', kind: 'unreachable', raw: 'x' } }]));
    expect(assistantRows()[0].content).toBe('Half an ans');
    expect(systemRows()[0].content).toBe(FAILED_MARKER);
  });

  it('a turn with only a tool chip (no text) still gets an assistant row carrying the chip', () => {
    persistSettledTurn(settled('done', [toolCall('c1'), {
      event: { type: 'tool-result', callId: 'c1', toolName: 'srv__echo', serverName: 'Echo', status: 'done', result: '42' },
    }]));

    expect(assistantRows()).toHaveLength(1);
    expect(assistantRows()[0].content).toBe('');
    expect(assistantRows()[0].toolCalls).toEqual([
      expect.objectContaining({ callId: 'c1', status: 'done', result: '42' }),
    ]);
  });

  it('Stop mid-tool-call persists the chip as error, not stuck "calling" forever', () => {
    persistSettledTurn(settled('aborted', [toolCall('c1')]));

    const row = assistantRows()[0];
    expect(row.toolCalls).toHaveLength(1);
    expect(row.toolCalls[0]).toMatchObject({ callId: 'c1', status: 'error' });
    expect(row.toolCalls[0].error).toBeTruthy();
  });

  it('tool calls that ran while preparing attachments are persisted with the answer', () => {
    let turn = withPreparedTools(createTurn('s1', 't1'), [
      { callId: 'prepare-a1', toolName: 'Extract_Text_from_Document', serverName: 'Tika', status: 'done', result: 'doc text' },
    ]);
    turn = applyStreamEvent(turn, { sessionId: 's1', turnId: 't1', round: 0, event: { type: 'text-delta', text: 'Summary' } });
    persistSettledTurn({ ...turn, status: 'done' });

    expect(assistantRows()[0].toolCalls[0]).toMatchObject({ callId: 'prepare-a1', serverName: 'Tika', result: 'doc text' });
  });
});

describe('persistSettledTurn — guards', () => {
  it('writes nothing when the session was deleted (the delete flow aborts, then removes the session)', () => {
    mockGetSession.mockReturnValue(null);
    persistSettledTurn(settled('aborted', [text('Partial')]));
    expect(mockAddMessage).not.toHaveBeenCalled();
    expect(mockNotifyChanged).not.toHaveBeenCalled();
  });

  it('skips the marker when the session vanished between the two writes', () => {
    mockGetSession.mockReturnValueOnce({ id: 's1' }).mockReturnValue(null);
    persistSettledTurn(settled('aborted', [text('Partial')]));
    expect(assistantRows()).toHaveLength(1);
    expect(systemRows()).toHaveLength(0);
  });

  it('never throws: a failed write is logged and swallowed', () => {
    mockAddMessage.mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    expect(() => persistSettledTurn(settled('done', [text('Hi')]))).not.toThrow();
  });
});
