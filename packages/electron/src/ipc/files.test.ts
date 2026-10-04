import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Captured ipcMain.handle registrations, keyed by channel. */
const handlers = new Map<string, (...args: unknown[]) => unknown>();

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
  },
  app: { getPath: () => os.tmpdir() },
  dialog: { showSaveDialog: vi.fn() },
}));

vi.mock('../messages/messages.js', () => ({
  getAttachmentForPrepare: vi.fn(),
  setAttachmentExtraction: vi.fn(),
  addAttachment: vi.fn(),
  getFile: vi.fn(),
}));

vi.mock('../mcp/mcp.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../mcp/mcp.js')>();
  return {
    ...actual,
    mcpManager: {
      getStatuses: vi.fn(() => []),
      getServerSummaries: vi.fn(() => []),
      resolveQualifiedName: vi.fn(() => 'tika__Extract_Text_from_Document'),
      callTool: vi.fn(),
    },
  };
});

const db = await import('../messages/messages.js');
const { mcpManager } = await import('../mcp/mcp.js');
const { dialog } = await import('electron');
const { registerFileHandlers } = await import('./files.js');
const enc = (t: string): Uint8Array => new TextEncoder().encode(t);

const TIKA = {
  name: 'Extract_Text_from_Document',
  description: 'Extract plain text from PDF, DOCX, XLSX using Apache Tika. Supports 1000+ file formats',
  inputSchema: { required: ['input_file_path'], properties: { input_file_path: { type: 'string', security: 'filepath' } } },
};

const connectTika = (): void => {
  vi.mocked(mcpManager.getStatuses).mockReturnValue([
    { serverId: 's1', status: 'connected', tools: [TIKA] } as never,
  ]);
  vi.mocked(mcpManager.getServerSummaries).mockReturnValue([
    { id: 's1', name: 'Tika', enabled: true, allowAttachments: true },
  ]);
};

const pdfRow = {
  id: 'a1',
  messageId: 'm1',
  filename: 'doc.pdf',
  mimeType: 'application/pdf',
  data: enc('%PDF-1.4'),
  size: 8,
};

const prepare = async (overrides: Record<string, unknown> = {}) => {
  const handler = handlers.get('files:prepare');
  if (!handler) throw new Error('files:prepare not registered');
  const results = (await handler({}, {
    ids: ['a1'],
    exposeLocalPaths: true,
    ...overrides,
  })) as Array<Record<string, unknown>>;
  return results[0];
};

beforeEach(() => {
  handlers.clear();
  vi.clearAllMocks();
  vi.mocked(mcpManager.getStatuses).mockReturnValue([]);
  vi.mocked(mcpManager.getServerSummaries).mockReturnValue([]);
  vi.mocked(mcpManager.resolveQualifiedName).mockReturnValue('tika__Extract_Text_from_Document');
  registerFileHandlers();
});

describe('files:saveTextFile', () => {
  it('writes the given contents to the chosen path and returns true', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-save-text-'));
    const target = path.join(dir, 'mcp-servers.json');
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: target } as never);

    const handler = handlers.get('files:saveTextFile');
    const result = await handler?.({}, '{"mcpServers":{}}', 'mcp-servers.json');

    expect(result).toBe(true);
    expect(fs.readFileSync(target, 'utf-8')).toBe('{"mcpServers":{}}');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns false and writes nothing when the save dialog is cancelled', async () => {
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: true, filePath: undefined } as never);

    const handler = handlers.get('files:saveTextFile');
    const result = await handler?.({}, '{"mcpServers":{}}', 'mcp-servers.json');

    expect(result).toBe(false);
  });
});

describe('files:addAttachment', () => {
  it('stores the MIME inferred from the filename, not the browser guess', () => {
    vi.mocked(db.addAttachment).mockImplementation((a) => ({ ...a, size: a.data.byteLength }));
    const handler = handlers.get('files:addAttachment');
    // Chromium reports application/octet-stream for .md.
    handler?.({}, 'm1', { name: 'readme.md', mimeType: 'application/octet-stream', data: enc('# T') });
    expect(vi.mocked(db.addAttachment).mock.calls[0][0].mimeType).toBe('text/markdown');
  });
});

describe('files:prepare', () => {
  it('returns cached text without calling any tool', async () => {
    vi.mocked(db.getAttachmentForPrepare).mockReturnValue({
      ...pdfRow,
      extractedText: 'cached contract text',
      extractedBy: 'tika__Extract_Text_from_Document',
    });
    connectTika();

    const result = await prepare();

    expect(result.extractedText).toBe('cached contract text');
    expect(mcpManager.callTool).not.toHaveBeenCalled();
  });

  it('runs the detected handler and persists the result', async () => {
    vi.mocked(db.getAttachmentForPrepare).mockReturnValue(pdfRow);
    vi.mocked(mcpManager.callTool).mockResolvedValue('the extracted text');
    connectTika();

    const result = await prepare();

    const [qualified, args] = vi.mocked(mcpManager.callTool).mock.calls[0];
    expect(qualified).toBe('tika__Extract_Text_from_Document');
    expect(typeof (args as Record<string, string>).input_file_path).toBe('string');
    expect(db.setAttachmentExtraction).toHaveBeenCalledWith('a1', 'the extracted text', qualified);
    expect(result.extractedText).toBe('the extracted text');
  });

  it('omits the path once text was extracted — the re-entrancy guard', async () => {
    vi.mocked(db.getAttachmentForPrepare).mockReturnValue(pdfRow);
    vi.mocked(mcpManager.callTool).mockResolvedValue('extracted');
    connectTika();

    // Handing the model a path to a file whose text it already has invites a
    // 60 s tool call once per agentic round.
    expect((await prepare()).localPath).toBeUndefined();
  });

  it('passes the real file path through untouched when it exists', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-files-'));
    const real = path.join(dir, 'doc.pdf');
    fs.writeFileSync(real, '%PDF-real');
    vi.mocked(db.getAttachmentForPrepare).mockReturnValue(pdfRow);
    vi.mocked(mcpManager.callTool).mockResolvedValue('text');
    connectTika();

    await prepare({ sourcePaths: { a1: real } });

    const [, args] = vi.mocked(mcpManager.callTool).mock.calls[0];
    expect((args as Record<string, string>).input_file_path).toBe(real);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('exposes a path when no handler can read the file', async () => {
    vi.mocked(db.getAttachmentForPrepare).mockReturnValue(pdfRow);

    const result = await prepare();

    expect(result.extractedText).toBeUndefined();
    expect(typeof result.localPath).toBe('string');
    expect(mcpManager.callTool).not.toHaveBeenCalled();
  });

  it('honours exposeLocalPaths: false', async () => {
    vi.mocked(db.getAttachmentForPrepare).mockReturnValue(pdfRow);
    expect((await prepare({ exposeLocalPaths: false })).localPath).toBeUndefined();
  });

  it('skips extraction for a text file — the bytes already are the text', async () => {
    vi.mocked(db.getAttachmentForPrepare).mockReturnValue({
      ...pdfRow,
      filename: 'app.js',
      mimeType: 'application/javascript',
      data: enc('console.log(1)'),
    });
    connectTika();

    const result = await prepare();

    expect(mcpManager.callTool).not.toHaveBeenCalled();
    expect(result.extractedText).toBeUndefined();
    // …but it still gets a path, so "run this script" can reach the file.
    expect(typeof result.localPath).toBe('string');
  });

  it('reports a failing tool as an error and still offers the path', async () => {
    vi.mocked(db.getAttachmentForPrepare).mockReturnValue(pdfRow);
    vi.mocked(mcpManager.callTool).mockRejectedValue(new Error('tika exploded'));
    connectTika();

    const result = await prepare();

    expect(result.error).toBe('tika exploded');
    expect(typeof result.localPath).toBe('string');
  });

  it('reports a renamed or disconnected server without throwing', async () => {
    vi.mocked(db.getAttachmentForPrepare).mockReturnValue(pdfRow);
    vi.mocked(mcpManager.resolveQualifiedName).mockReturnValue(null);
    connectTika();

    const result = await prepare();

    expect(result.error).toContain('no longer available');
  });

  it('skips a server barred from attachments', async () => {
    vi.mocked(db.getAttachmentForPrepare).mockReturnValue(pdfRow);
    vi.mocked(mcpManager.getStatuses).mockReturnValue([
      { serverId: 's1', status: 'connected', tools: [TIKA] } as never,
    ]);
    vi.mocked(mcpManager.getServerSummaries).mockReturnValue([
      { id: 's1', name: 'Tika', enabled: true, allowAttachments: false },
    ]);

    const result = await prepare();

    expect(mcpManager.callTool).not.toHaveBeenCalled();
    expect(typeof result.localPath).toBe('string');
  });

  it('names the server and tool that read the file, for the tool chip', async () => {
    vi.mocked(db.getAttachmentForPrepare).mockReturnValue(pdfRow);
    vi.mocked(mcpManager.callTool).mockResolvedValue('extracted');
    connectTika();

    const result = await prepare();

    expect(result.serverName).toBe('Tika');
    expect(result.toolName).toBe('Extract_Text_from_Document');
  });

  it('reports a missing attachment instead of throwing', async () => {
    vi.mocked(db.getAttachmentForPrepare).mockReturnValue(null);
    expect((await prepare()).error).toBe('Attachment not found');
  });

  it('one failing attachment does not block the others', async () => {
    vi.mocked(db.getAttachmentForPrepare).mockImplementation((id: string) =>
      id === 'a1' ? null : { ...pdfRow, id },
    );
    const handler = handlers.get('files:prepare');
    const results = (await handler?.({}, {
      ids: ['a1', 'a2'],
      exposeLocalPaths: true,
    })) as Array<Record<string, unknown>>;

    expect(results).toHaveLength(2);
    expect(results[0].error).toBe('Attachment not found');
    expect(typeof results[1].localPath).toBe('string');
  });
});
