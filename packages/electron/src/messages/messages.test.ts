import { describe, it, expect, vi } from 'vitest';

vi.mock('./messages.data.js', () => ({
  addAttachment: vi.fn((a: { data: Uint8Array }) => ({ ...a, size: a.data.byteLength })),
  getFile: vi.fn(),
  getMessages: vi.fn(),
  addMessage: vi.fn(),
  deleteMessagesFrom: vi.fn(),
  searchSessionsByContent: vi.fn(),
}));

const { addAttachmentFromFile } = await import('./messages.js');
const { addAttachment } = await import('./messages.data.js');

const enc = (t: string): Uint8Array => new TextEncoder().encode(t);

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
