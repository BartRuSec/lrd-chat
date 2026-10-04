import { describe, it, expect, beforeEach, vi } from 'vitest';

/** Captured ipcMain.handle registrations, keyed by channel. */
const handlers = new Map<string, (...args: unknown[]) => unknown>();

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
  },
}));

vi.mock('../messages/messages.js', () => ({
  addAttachment: vi.fn(),
  getFile: vi.fn(),
}));

// The actual prepare/save/read BEHAVIOR is unit-tested directly against
// `files/files.ts`/`files/files.io.ts` — this file only verifies the IPC
// layer delegates to it, so `files/files.js` is mocked as a black box here.
vi.mock('../files/files.js', () => ({
  prepareAttachments: vi.fn(),
  saveArtifact: vi.fn(),
  saveTextFile: vi.fn(),
  readArtifact: vi.fn(),
}));

const messages = await import('../messages/messages.js');
const files = await import('../files/files.js');
const { registerFileHandlers } = await import('./files.js');
const enc = (t: string): Uint8Array => new TextEncoder().encode(t);

beforeEach(() => {
  handlers.clear();
  vi.clearAllMocks();
  registerFileHandlers();
});

describe('files:addAttachment', () => {
  it('stores the MIME inferred from the filename, not the browser guess', () => {
    vi.mocked(messages.addAttachment).mockImplementation((a) => ({ ...a, size: a.data.byteLength }));
    const handler = handlers.get('files:addAttachment');
    // Chromium reports application/octet-stream for .md.
    handler?.({}, 'm1', { name: 'readme.md', mimeType: 'application/octet-stream', data: enc('# T') });
    expect(vi.mocked(messages.addAttachment).mock.calls[0][0].mimeType).toBe('text/markdown');
  });
});

describe('files:getFile', () => {
  it('delegates to messages.getFile', () => {
    vi.mocked(messages.getFile).mockReturnValue({ data: enc('x'), mime: 'text/plain' });
    const handler = handlers.get('files:getFile');

    const result = handler?.({}, 'a1');

    expect(messages.getFile).toHaveBeenCalledWith('a1');
    expect(result).toEqual({ data: enc('x'), mime: 'text/plain' });
  });

  it('wraps db errors', () => {
    vi.mocked(messages.getFile).mockImplementation(() => {
      throw new Error('boom');
    });
    const handler = handlers.get('files:getFile');

    expect(() => handler?.({}, 'a1')).toThrow('Failed to get file:');
  });
});

describe('files:prepare', () => {
  it('delegates to files.prepareAttachments', async () => {
    vi.mocked(files.prepareAttachments).mockResolvedValue([{ id: 'a1', localPath: '/tmp/a1' }]);
    const handler = handlers.get('files:prepare');
    const req = { ids: ['a1'], exposeLocalPaths: true };

    const result = await handler?.({}, req);

    expect(files.prepareAttachments).toHaveBeenCalledWith(['a1'], req);
    expect(result).toEqual([{ id: 'a1', localPath: '/tmp/a1' }]);
  });
});

describe('files:saveArtifact', () => {
  it('delegates to files.saveArtifact', async () => {
    vi.mocked(files.saveArtifact).mockResolvedValue(true);
    const handler = handlers.get('files:saveArtifact');

    const result = await handler?.({}, '/tmp/report.pdf', 'report.pdf');

    expect(files.saveArtifact).toHaveBeenCalledWith('/tmp/report.pdf', 'report.pdf');
    expect(result).toBe(true);
  });
});

describe('files:saveTextFile', () => {
  it('delegates to files.saveTextFile', async () => {
    vi.mocked(files.saveTextFile).mockResolvedValue(true);
    const handler = handlers.get('files:saveTextFile');

    const result = await handler?.({}, '{"mcpServers":{}}', 'mcp-servers.json');

    expect(files.saveTextFile).toHaveBeenCalledWith('{"mcpServers":{}}', 'mcp-servers.json');
    expect(result).toBe(true);
  });
});

describe('files:readArtifact', () => {
  it('delegates to files.readArtifact', async () => {
    vi.mocked(files.readArtifact).mockResolvedValue({ name: 'a.txt', mimeType: 'text/plain', data: enc('hi') });
    const handler = handlers.get('files:readArtifact');

    const result = await handler?.({}, '/tmp/a.txt');

    expect(files.readArtifact).toHaveBeenCalledWith('/tmp/a.txt');
    expect(result).toEqual({ name: 'a.txt', mimeType: 'text/plain', data: enc('hi') });
  });
});
