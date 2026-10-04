import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { safeFilename, isReadableFile, resolveAttachmentPath, materializeAttachment, sweepWorkspace } from './mcp.workspace.js';

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const attachment = { id: 'att-1', filename: 'doc.pdf', data: enc('%PDF-1.4') };

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-ws-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('safeFilename', () => {
  it('strips traversal and keeps the extension', () => {
    expect(safeFilename('../../etc/passwd')).toBe('passwd');
    expect(safeFilename('/tmp/../doc.pdf')).toBe('doc.pdf');
    expect(safeFilename('doc.pdf')).toBe('doc.pdf');
  });

  it('replaces unsafe characters and leading dots', () => {
    expect(safeFilename('umowa najmu (2).pdf')).toBe('umowa_najmu__2_.pdf');
    expect(safeFilename('.ssh')).toBe('ssh');
    expect(safeFilename('żółć.txt')).toMatch(/\.txt$/);
  });

  it('clamps length and never returns an empty name', () => {
    expect(safeFilename(`${'a'.repeat(300)}.txt`).length).toBeLessThanOrEqual(120);
    expect(safeFilename('')).toBe('attachment.bin');
    expect(safeFilename('...')).toBe('attachment.bin');
  });
});

describe('resolveAttachmentPath', () => {
  it('uses the real file and writes nothing when it exists', () => {
    const real = path.join(tmpDir, 'real.pdf');
    fs.writeFileSync(real, '%PDF-real');
    expect(resolveAttachmentPath(attachment, real)).toBe(real);
    expect(fs.readFileSync(real, 'utf8')).toBe('%PDF-real');
  });

  it('materializes from the stored bytes when no path was supplied', () => {
    const resolved = resolveAttachmentPath(attachment);
    expect(resolved).not.toBe('');
    expect(fs.readFileSync(resolved, 'utf8')).toBe('%PDF-1.4');
    expect(path.basename(resolved)).toBe('doc.pdf');
  });

  it('falls back when the supplied path is missing, a directory, or not a file', () => {
    // The renderer supplies this path, so it is untrusted.
    for (const bad of [path.join(tmpDir, 'gone.pdf'), tmpDir, '']) {
      const resolved = resolveAttachmentPath(attachment, bad);
      expect(resolved).not.toBe(bad);
      expect(fs.readFileSync(resolved, 'utf8')).toBe('%PDF-1.4');
    }
  });
});

describe('materializeAttachment', () => {
  it('is idempotent within a run', () => {
    const first = materializeAttachment('att-x', 'a.txt', enc('one'));
    const second = materializeAttachment('att-x', 'a.txt', enc('one'));
    expect(second).toBe(first);
  });

  it('keeps two attachments apart even with the same filename', () => {
    const a = materializeAttachment('id-a', 'same.txt', enc('A'));
    const b = materializeAttachment('id-b', 'same.txt', enc('B'));
    expect(a).not.toBe(b);
    expect(fs.readFileSync(a, 'utf8')).toBe('A');
    expect(fs.readFileSync(b, 'utf8')).toBe('B');
  });
});

describe('sweepWorkspace', () => {
  it('removes what was materialized and tolerates a second run', () => {
    const file = materializeAttachment('att-sweep', 'x.txt', enc('bye'));
    expect(isReadableFile(file)).toBe(true);
    sweepWorkspace();
    expect(isReadableFile(file)).toBe(false);
    expect(() => sweepWorkspace()).not.toThrow();
  });

  it('leaves another run\'s directory alone', () => {
    // Two app instances must not wipe each other's attachment copies.
    const root = path.join(os.tmpdir(), 'lrd-chat');
    const otherRun = path.join(root, 'some-other-run-nonce');
    fs.mkdirSync(otherRun, { recursive: true });
    const otherFile = path.join(otherRun, 'theirs.txt');
    fs.writeFileSync(otherFile, 'not mine');

    materializeAttachment('att-mine', 'mine.txt', enc('mine'));
    sweepWorkspace();

    expect(fs.readFileSync(otherFile, 'utf8')).toBe('not mine');
    fs.rmSync(otherRun, { recursive: true, force: true });
  });

  it('never touches a file outside the app temp tree', () => {
    const userFile = path.join(tmpDir, 'mine.txt');
    fs.writeFileSync(userFile, 'keep me');
    sweepWorkspace();
    expect(fs.readFileSync(userFile, 'utf8')).toBe('keep me');
  });
});
