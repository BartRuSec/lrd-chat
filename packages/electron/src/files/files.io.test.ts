import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ATTACHMENT_ARTIFACT_MAX_BYTES } from '@lrd-chat/shared/constants';

vi.mock('electron', () => ({
  dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
}));

const { dialog } = await import('electron');
const { saveArtifact, saveTextFile, openTextFile, readArtifact } = await import('./files.io.js');

describe('saveTextFile', () => {
  it('writes the given contents to the chosen path and returns true', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-save-text-'));
    const target = path.join(dir, 'mcp-servers.json');
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: target } as never);

    const result = await saveTextFile('{"mcpServers":{}}', 'mcp-servers.json');

    expect(result).toBe(true);
    expect(fs.readFileSync(target, 'utf-8')).toBe('{"mcpServers":{}}');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns false and writes nothing when the save dialog is cancelled', async () => {
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: true, filePath: undefined } as never);

    const result = await saveTextFile('{"mcpServers":{}}', 'mcp-servers.json');

    expect(result).toBe(false);
  });
});

describe('openTextFile', () => {
  it('reads the chosen file and returns its path + contents', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-open-text-'));
    const source = path.join(dir, 'mcp-servers.json');
    fs.writeFileSync(source, '{ "mcpServers": { "Echo": { "type": "stdio" } } }', 'utf-8');
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [source] } as never);

    const result = await openTextFile();

    expect(result).toEqual({ path: source, contents: '{ "mcpServers": { "Echo": { "type": "stdio" } } }' });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns null when the open dialog is cancelled', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: true, filePaths: [] } as never);

    const result = await openTextFile();

    expect(result).toBeNull();
  });

  it('returns null when the chosen file cannot be read', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({
      canceled: false,
      filePaths: [path.join(os.tmpdir(), 'lrd-does-not-exist-xyz.json')],
    } as never);

    const result = await openTextFile();

    expect(result).toBeNull();
  });
});

describe('saveArtifact', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects a non-string path without opening the dialog', async () => {
    await expect(saveArtifact(undefined as never, 'umowa.pdf')).rejects.toThrow(
      'file path must be a non-empty string',
    );
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
  });

  it('rejects an empty path without opening the dialog', async () => {
    await expect(saveArtifact('', 'umowa.pdf')).rejects.toThrow('file path must be a non-empty string');
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
  });

  it('rejects a relative path without opening the dialog', async () => {
    await expect(saveArtifact('out/umowa.pdf', 'umowa.pdf')).rejects.toThrow(
      'file path must be absolute: out/umowa.pdf',
    );
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
  });

  it('copies the source file to the chosen path and leaves the original in place', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-save-artifact-'));
    const source = path.join(dir, 'umowa.pdf');
    fs.writeFileSync(source, '%PDF-1.4 artifact');
    const target = path.join(dir, 'Saved', 'umowa.pdf');
    fs.mkdirSync(path.join(dir, 'Saved'));
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: target } as never);

    const result = await saveArtifact(source, 'umowa.pdf');

    expect(result).toBe(true);
    expect(fs.readFileSync(target, 'utf-8')).toBe('%PDF-1.4 artifact');
    expect(fs.existsSync(source)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns false and copies nothing when the save dialog is cancelled', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-save-artifact-'));
    const source = path.join(dir, 'umowa.pdf');
    fs.writeFileSync(source, '%PDF-1.4 artifact');
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: true, filePath: undefined } as never);

    const result = await saveArtifact(source, 'umowa.pdf');

    expect(result).toBe(false);
    expect(fs.existsSync(source)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('readArtifact', () => {
  it('rejects a non-string path', async () => {
    await expect(readArtifact(undefined as never)).rejects.toThrow('file path must be a non-empty string');
  });

  it('rejects an empty path', async () => {
    await expect(readArtifact('')).rejects.toThrow('file path must be a non-empty string');
  });

  it('rejects a relative path', async () => {
    await expect(readArtifact('out/umowa.pdf')).rejects.toThrow('file path must be absolute: out/umowa.pdf');
  });

  it('rejects a path that does not exist', async () => {
    const missing = path.join(os.tmpdir(), 'lrd-no-such-artifact-xyz.pdf');
    await expect(readArtifact(missing)).rejects.toThrow(`file does not exist: ${missing}`);
  });

  it('rejects a path that is a directory', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-artifact-dir-'));

    await expect(readArtifact(dir)).rejects.toThrow('file is not a regular file');

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads the file and returns its name, mime and bytes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-read-artifact-'));
    const source = path.join(dir, 'umowa.pdf');
    fs.writeFileSync(source, '%PDF-1.4 artifact');

    const result = await readArtifact(source);

    expect(result).toEqual({
      name: 'umowa.pdf',
      mimeType: 'application/pdf',
      data: new Uint8Array(Buffer.from('%PDF-1.4 artifact', 'utf-8')),
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns null when the file exceeds the size cap', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-read-artifact-cap-'));
    const source = path.join(dir, 'huge.pdf');
    const fd = fs.openSync(source, 'w');
    fs.ftruncateSync(fd, ATTACHMENT_ARTIFACT_MAX_BYTES + 1); // sparse — no disk cost
    fs.closeSync(fd);

    const result = await readArtifact(source);

    expect(result).toBeNull();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
