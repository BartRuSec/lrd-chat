import { describe, it, expect } from 'vitest';
import { FAILED_MARKER, STOPPED_MARKER } from '@lrd-chat/shared/constants';
import { appendToLastUserMessage, buildRetrySuffix, findRetryableTurn } from './retry';
import type { Message } from '../types';

const msg = (id: string, role: Message['role'], content = 'x', extra: Partial<Message> = {}): Message =>
  ({ id, sessionId: 's', role, content, ...extra }) as Message;

describe('findRetryableTurn', () => {
  it('finds user → partial assistant → failed marker', () => {
    const rows = [msg('u', 'user'), msg('a', 'assistant'), msg('m', 'system', FAILED_MARKER)];
    expect(findRetryableTurn(rows)).toMatchObject({ userMessage: { id: 'u' }, partial: { id: 'a' }, deleteFromId: 'a' });
  });
  it('finds user → stopped marker with no partial', () => {
    const rows = [msg('u', 'user'), msg('m', 'system', STOPPED_MARKER)];
    expect(findRetryableTurn(rows)).toMatchObject({ partial: null, deleteFromId: 'm' });
  });
  it('is null for a finished turn, a trailing user row, or an unrelated system row', () => {
    expect(findRetryableTurn([msg('u', 'user'), msg('a', 'assistant')])).toBeNull();
    expect(findRetryableTurn([msg('a', 'assistant'), msg('u', 'user')])).toBeNull();
    expect(findRetryableTurn([msg('u', 'user'), msg('m', 'system', 'note')])).toBeNull();
    expect(findRetryableTurn([msg('m', 'system', FAILED_MARKER)])).toBeNull();
    expect(findRetryableTurn([])).toBeNull();
  });
});

describe('buildRetrySuffix', () => {
  it('lists only successful results and caps long ones', () => {
    const partial = msg('a', 'assistant', 'x', {
      toolCalls: [
        { callId: '1', toolName: 'search', serverName: 'SearxNG', status: 'done', result: 'found it' },
        { callId: '2', toolName: 'read', serverName: 'SearxNG', status: 'error', error: 'boom' },
        { callId: '3', toolName: 'big', serverName: 'SearxNG', status: 'done', result: 'y'.repeat(5000) },
      ],
    });
    const text = buildRetrySuffix(partial) ?? '';
    expect(text).toContain('[SearxNG / search]\nfound it');
    expect(text).not.toContain('[SearxNG / read]');
    expect(text).toContain('[... truncated ...]');
    expect(text).not.toContain('y'.repeat(4001));
  });
  it('is undefined with nothing to reuse', () => {
    expect(buildRetrySuffix(null)).toBeUndefined();
    expect(buildRetrySuffix(msg('a', 'assistant'))).toBeUndefined();
  });
});

describe('appendToLastUserMessage', () => {
  it('appends to the last user message only (string and parts)', () => {
    const h = [
      { role: 'user' as const, content: 'first' },
      { role: 'assistant' as const, content: 'ok' },
      { role: 'user' as const, content: 'q' },
    ];
    expect(appendToLastUserMessage(h, '!')[2].content).toBe('q!');
    expect(appendToLastUserMessage(h, '!')[0].content).toBe('first');
    const parts = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'q' }] }];
    expect(appendToLastUserMessage(parts, '!')[0].content).toEqual([
      { type: 'text', text: 'q' },
      { type: 'text', text: '!' },
    ]);
  });
});
