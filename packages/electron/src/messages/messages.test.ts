import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FileData, Message } from '../types.js';

vi.mock('./messages.data.js', () => ({
  addAttachment: vi.fn((a: { data: Uint8Array }) => ({ ...a, size: a.data.byteLength })),
  getFile: vi.fn(),
  getMessages: vi.fn(),
  addMessage: vi.fn(),
  deleteMessagesFrom: vi.fn(),
  searchSessionsByContent: vi.fn(),
  getSessionIdForMessage: vi.fn(),
}));

vi.mock('../notify/notify.js', () => ({
  notifier: { notifyChanged: vi.fn() },
}));

const { MESSAGE_EVENTS, MESSAGE_FILE_EVENTS, addAttachmentFromFile } = await import('./messages.js');
const { addAttachment, addMessage, deleteMessagesFrom, getSessionIdForMessage } = await import('./messages.data.js');
const { notifier } = await import('../notify/notify.js');

const enc = (t: string): Uint8Array => new TextEncoder().encode(t);

/** The private channel handlers are only reachable through the event arrays. */
const handler = (channel: string): ((...args: unknown[]) => unknown) => {
  const all = [...MESSAGE_EVENTS, ...MESSAGE_FILE_EVENTS];
  const found = all.find((e) => e.channel === channel);
  if (!found) throw new Error(`handler for ${channel} not found`);
  return found.handler as unknown as (...args: unknown[]) => unknown;
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('addAttachmentFromFile', () => {
  it('stores the MIME inferred from the filename, not the browser guess', () => {
    // Chromium reports application/octet-stream for .md.
    addAttachmentFromFile('m1', { name: 'readme.md', mimeType: 'application/octet-stream', data: enc('# T') });
    expect(vi.mocked(addAttachment).mock.calls[0][0].mimeType).toBe('text/markdown');
  });

  it('returns only the trimmed metadata shape, not the stored row', () => {
    const result = addAttachmentFromFile('m1', { name: 'note.txt', mimeType: 'text/plain', data: enc('hi') });
    expect(result).toEqual({ id: expect.any(String), messageId: 'm1', filename: 'note.txt', mimeType: 'text/plain', size: 2 });
  });
});

describe('channel wrappers broadcast data:changed after the write', () => {
  it('messages:add notifies the saved message session', () => {
    const saved: Message = { id: 'm1', sessionId: 's9', role: 'user', content: 'hi', createdAt: 1 };
    vi.mocked(addMessage).mockReturnValueOnce(saved);

    const result = handler('messages:add')({ id: 'm1', sessionId: 's9', role: 'user', content: 'hi' });

    expect(result).toBe(saved);
    expect(notifier.notifyChanged).toHaveBeenCalledTimes(1);
    expect(notifier.notifyChanged).toHaveBeenCalledWith('messages', 's9');
  });

  it('messages:deleteFrom notifies the session', () => {
    handler('messages:deleteFrom')('s9', 'm1');

    expect(vi.mocked(deleteMessagesFrom)).toHaveBeenCalledWith('s9', 'm1');
    expect(notifier.notifyChanged).toHaveBeenCalledTimes(1);
    expect(notifier.notifyChanged).toHaveBeenCalledWith('messages', 's9');
  });

  it('files:addAttachment notifies the message session (getMessages joins the attachment metadata)', () => {
    vi.mocked(getSessionIdForMessage).mockReturnValueOnce('s9');
    const fileData: FileData = { name: 'note.txt', mimeType: 'text/plain', data: enc('hi') };

    handler('files:addAttachment')('m1', fileData);

    expect(notifier.notifyChanged).toHaveBeenCalledTimes(1);
    expect(notifier.notifyChanged).toHaveBeenCalledWith('messages', 's9');
  });

  it('files:addAttachment without a resolvable session does not broadcast', () => {
    vi.mocked(getSessionIdForMessage).mockReturnValueOnce(null);
    const fileData: FileData = { name: 'note.txt', mimeType: 'text/plain', data: enc('hi') };

    handler('files:addAttachment')('ghost', fileData);

    expect(notifier.notifyChanged).not.toHaveBeenCalled();
  });
});
