import { describe, it, expect, vi } from 'vitest';
import {
  IMAGE_TOKEN_ESTIMATE,
  isTextLikeMime,
  uint8ToBase64,
  toDataUrl,
  fileToContentPart,
  buildContentParts,
  buildStoredContentParts,
} from './contentParts';
import type { FileData } from '../types';

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

const imgFile: FileData = { name: 'cat.png', mimeType: 'image/png', data: enc('img-bytes') };
const txtFile: FileData = { name: 'notes.txt', mimeType: 'text/plain', data: enc('hello file') };
const mdFile: FileData = { name: 'readme.md', mimeType: 'text/markdown', data: enc('# Title') };
const jsonFile: FileData = { name: 'data.json', mimeType: 'application/json', data: enc('{"a":1}') };
const pdfFile: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: enc('%PDF-1.4') };
const binFile: FileData = { name: 'blob.bin', mimeType: 'application/octet-stream', data: enc('raw') };

describe('uint8ToBase64', () => {
  it('encodes to base64', () => {
    expect(uint8ToBase64(enc('hello'))).toBe('aGVsbG8=');
    expect(uint8ToBase64(enc(''))).toBe('');
  });

  it('handles buffers larger than one chunk without stack overflow', () => {
    const big = new Uint8Array(0x20000).fill(0x61);
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(uint8ToBase64(big)), (c) => c.charCodeAt(0)));
    expect(decoded.length).toBe(0x20000);
  });
});

describe('toDataUrl', () => {
  it('builds a data URL with the file mime type', () => {
    expect(toDataUrl(imgFile)).toBe(`data:image/png;base64,${uint8ToBase64(enc('img-bytes'))}`);
  });
});

describe('isTextLikeMime', () => {
  it('accepts text/* and common structured text mimetypes', () => {
    expect(isTextLikeMime('text/plain')).toBe(true);
    expect(isTextLikeMime('text/markdown')).toBe(true);
    expect(isTextLikeMime('application/json')).toBe(true);
    expect(isTextLikeMime('application/JSON')).toBe(true);
    expect(isTextLikeMime('application/xml')).toBe(true);
  });

  it('rejects binary and non-text mimetypes', () => {
    expect(isTextLikeMime('application/pdf')).toBe(false);
    expect(isTextLikeMime('image/png')).toBe(false);
    expect(isTextLikeMime('application/octet-stream')).toBe(false);
  });
});

describe('fileToContentPart', () => {
  it('maps images to image_url data-URL parts', () => {
    expect(fileToContentPart(imgFile)).toEqual({
      type: 'image_url',
      image_url: { url: `data:image/png;base64,${uint8ToBase64(enc('img-bytes'))}` },
    });
  });

  it('maps text files to a labeled text part', () => {
    expect(fileToContentPart(txtFile)).toEqual({ type: 'text', text: '[File: notes.txt]\nhello file' });
    expect(fileToContentPart(jsonFile)).toEqual({ type: 'text', text: '[File: data.json]\n{"a":1}' });
  });

  it('returns null for unsupported file types', () => {
    expect(fileToContentPart(pdfFile)).toBeNull();
    expect(fileToContentPart(binFile)).toBeNull();
  });
});

describe('buildContentParts', () => {
  it('returns the plain string when there are no files', () => {
    expect(buildContentParts('hello')).toBe('hello');
    expect(buildContentParts('hello', [])).toBe('hello');
    expect(buildContentParts('hello', undefined)).toBe('hello');
  });

  it('puts the text part first, then file parts', () => {
    expect(buildContentParts('describe', [imgFile, txtFile])).toEqual([
      { type: 'text', text: 'describe' },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${uint8ToBase64(enc('img-bytes'))}` } },
      { type: 'text', text: '[File: notes.txt]\nhello file' },
    ]);
  });

  it('omits an empty text part', () => {
    expect(buildContentParts('', [imgFile])).toEqual([
      { type: 'image_url', image_url: { url: `data:image/png;base64,${uint8ToBase64(enc('img-bytes'))}` } },
    ]);
    expect(buildContentParts('   ', [mdFile])).toEqual([{ type: 'text', text: '[File: readme.md]\n# Title' }]);
  });

  it('skips unsupported files and falls back to the plain string when nothing survives', () => {
    expect(buildContentParts('only pdf', [pdfFile])).toBe('only pdf');
    expect(buildContentParts('', [pdfFile])).toBe('');
  });
});

describe('buildStoredContentParts', () => {
  const meta = (id: string, filename: string, mimeType: string) => ({ id, filename, mimeType });

  it('rebuilt parts from stored attachments (blob via getFile)', async () => {
    const getFile = vi.fn(async (id: string) =>
      id === 'a-img' ? { data: enc('stored-img'), mime: 'image/png' } : null,
    );
    const result = await buildStoredContentParts(
      { content: 'old question', attachments: [meta('a-img', 'old.png', 'image/png'), meta('a-pdf', 'old.pdf', 'application/pdf')] },
      getFile,
    );
    expect(getFile).toHaveBeenCalledWith('a-img');
    expect(getFile).toHaveBeenCalledWith('a-pdf');
    expect(result).toEqual([
      { type: 'text', text: 'old question' },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${uint8ToBase64(enc('stored-img'))}` } },
    ]);
  });

  it('skips attachments whose blob is missing or unreadable', async () => {
    const throwing = vi.fn(async () => { throw new Error('db gone'); });
    const result = await buildStoredContentParts(
      { content: 'question', attachments: [meta('a1', 'x.txt', 'text/plain')] },
      throwing,
    );
    expect(result).toBe('question');

    const nullFile = vi.fn(async () => null);
    const result2 = await buildStoredContentParts(
      { content: '', attachments: [meta('a2', 'y.pdf', 'application/pdf')] },
      nullFile,
    );
    expect(result2).toBe('');
  });

  it('handles messages without attachments', async () => {
    const result = await buildStoredContentParts({ content: 'plain' }, async () => null);
    expect(result).toBe('plain');
  });

  it('falls back to plain text when all files are unsupported', async () => {
    const result = await buildStoredContentParts(
      { content: 'with pdf', attachments: [meta('a1', 'x.pdf', 'application/pdf')] },
      async () => ({ data: enc('%PDF'), mime: 'application/pdf' }),
    );
    expect(result).toBe('with pdf');
  });
});

describe('IMAGE_TOKEN_ESTIMATE', () => {
  it('is a fixed positive budget value', () => {
    expect(IMAGE_TOKEN_ESTIMATE).toBeGreaterThan(0);
  });
});