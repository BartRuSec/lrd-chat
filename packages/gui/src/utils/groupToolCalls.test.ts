import { describe, it, expect } from 'vitest';
import { groupCallsByServer, summarizeStatus } from './groupToolCalls';
import type { ToolCallDisplay } from '@lrd-chat/shared/turn';

const call = (over: Partial<ToolCallDisplay> & Pick<ToolCallDisplay, 'callId' | 'toolName' | 'serverName'>): ToolCallDisplay => ({
  status: 'done',
  ...over,
});

describe('summarizeStatus', () => {
  it('an in-flight call always wins, even alongside a done/error one', () => {
    const s = summarizeStatus([
      call({ callId: 'c1', toolName: 't', serverName: 's', status: 'error' }),
      call({ callId: 'c2', toolName: 't', serverName: 's', status: 'calling' }),
    ]);
    expect(s.status).toBe('calling');
  });

  it('green (done) as soon as ANY call succeeded, even alongside failures — answers "did it work at all"', () => {
    const s = summarizeStatus([
      call({ callId: 'c1', toolName: 't', serverName: 's', status: 'done' }),
      call({ callId: 'c2', toolName: 't', serverName: 's', status: 'error' }),
      call({ callId: 'c3', toolName: 't', serverName: 's', status: 'error' }),
    ]);
    expect(s.status).toBe('done');
    expect(s.successCount).toBe(1);
    expect(s.errorCount).toBe(2);
    expect(s.total).toBe(3);
  });

  it('red only when every call failed', () => {
    const s = summarizeStatus([
      call({ callId: 'c1', toolName: 't', serverName: 's', status: 'error' }),
      call({ callId: 'c2', toolName: 't', serverName: 's', status: 'error' }),
    ]);
    expect(s.status).toBe('error');
    expect(s.successCount).toBe(0);
    expect(s.errorCount).toBe(2);
  });

  it('done when every call is done', () => {
    const s = summarizeStatus([
      call({ callId: 'c1', toolName: 't', serverName: 's', status: 'done' }),
      call({ callId: 'c2', toolName: 't', serverName: 's', status: 'done' }),
    ]);
    expect(s.status).toBe('done');
    expect(s.errorCount).toBe(0);
  });

  it('green (done) alongside calls blocked by the turn budget, same as alongside failures', () => {
    const s = summarizeStatus([
      call({ callId: 'c1', toolName: 't', serverName: 's', status: 'done' }),
      call({ callId: 'c2', toolName: 't', serverName: 's', status: 'limited' }),
      call({ callId: 'c3', toolName: 't', serverName: 's', status: 'limited' }),
    ]);
    expect(s.status).toBe('done');
    expect(s.successCount).toBe(1);
    expect(s.limitedCount).toBe(2);
    expect(s.errorCount).toBe(0);
  });

  it('amber (limited) when nothing succeeded and nothing genuinely failed, only budget-blocked', () => {
    const s = summarizeStatus([
      call({ callId: 'c1', toolName: 't', serverName: 's', status: 'limited' }),
      call({ callId: 'c2', toolName: 't', serverName: 's', status: 'limited' }),
    ]);
    expect(s.status).toBe('limited');
    expect(s.successCount).toBe(0);
    expect(s.errorCount).toBe(0);
    expect(s.limitedCount).toBe(2);
  });

  it('a genuine failure outranks a budget-blocked call when neither succeeded', () => {
    const s = summarizeStatus([
      call({ callId: 'c1', toolName: 't', serverName: 's', status: 'error' }),
      call({ callId: 'c2', toolName: 't', serverName: 's', status: 'limited' }),
    ]);
    expect(s.status).toBe('error');
  });
});

describe('groupCallsByServer', () => {
  it('groups by server only, preserving each server\'s calls in exact chronological order — NOT re-grouped by tool name', () => {
    const calls: ToolCallDisplay[] = [
      call({ callId: 'c1', toolName: 'search', serverName: 'Alpha' }),
      call({ callId: 'c2', toolName: 'fetch', serverName: 'Alpha' }),
      call({ callId: 'c3', toolName: 'search', serverName: 'Alpha' }), // search again, out of "grouped" order
      call({ callId: 'c4', toolName: 'read', serverName: 'Beta' }),
    ];

    const groups = groupCallsByServer(calls);

    expect(groups.map((g) => g.serverName)).toEqual(['Alpha', 'Beta']);

    const alpha = groups[0];
    // Chronological, not grouped: search, fetch, search — never search(2) then fetch(1).
    expect(alpha.calls.map((c) => c.callId)).toEqual(['c1', 'c2', 'c3']);
    expect(alpha.calls.map((c) => c.toolName)).toEqual(['search', 'fetch', 'search']);

    const beta = groups[1];
    expect(beta.calls.map((c) => c.callId)).toEqual(['c4']);
  });

  it('a single server, single call produces one group with one call', () => {
    const calls: ToolCallDisplay[] = [call({ callId: 'c1', toolName: 'echo', serverName: 'Alpha' })];
    const groups = groupCallsByServer(calls);
    expect(groups).toHaveLength(1);
    expect(groups[0].calls).toHaveLength(1);
  });

  it('an empty list produces no groups', () => {
    expect(groupCallsByServer([])).toEqual([]);
  });
});
