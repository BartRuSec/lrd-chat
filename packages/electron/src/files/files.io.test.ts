import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('electron', () => ({
  dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
}));

const { dialog } = await import('electron');
const { saveTextFile, openTextFile } = await import('./files.io.js');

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
