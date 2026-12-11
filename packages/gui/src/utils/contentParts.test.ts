import { describe, it, expect, vi } from 'vitest';
import {
  IMAGE_TOKEN_ESTIMATE,
  isTextLikeMime,
  uint8ToBase64,
  toDataUrl,
  fileToContentParts,
  buildContentParts,
  buildStoredContentParts,
  truncateForModel,
  formatBytes,
  type PreparedAttachment,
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

describe('fileToContentParts', () => {
  it('maps images to image_url data-URL parts', () => {
    expect(fileToContentParts(imgFile)).toEqual([
      {
        type: 'image_url',
        image_url: { url: `data:image/png;base64,${uint8ToBase64(enc('img-bytes'))}` },
      },
    ]);
  });

  it('maps text files to a labeled text part carrying the content', () => {
    const [part] = fileToContentParts(txtFile);
    expect(part).toMatchObject({ type: 'text' });
    expect((part as { text: string }).text).toContain('hello file');
    expect((part as { text: string }).text).toContain('notes.txt');
  });

  it('never returns an empty array — a binary is announced, not dropped', () => {
    for (const file of [pdfFile, binFile, imgFile, txtFile, jsonFile]) {
      expect(fileToContentParts(file).length).toBeGreaterThan(0);
    }
  });

  it('describes an unreadable binary with filename, mime and size', () => {
    const [part] = fileToContentParts(pdfFile);
    const text = (part as { text: string }).text;
    expect(text).toContain('doc.pdf');
    expect(text).toContain('application/pdf');
    expect(text).toContain(formatBytes(pdfFile.data.byteLength));
    expect(text).toContain('Content not included');
  });

  it('adds the on-disk path when one is known', () => {
    const prepared: PreparedAttachment = { id: 'a1', localPath: '/Users/b/Downloads/doc.pdf' };
    const text = (fileToContentParts(pdfFile, prepared)[0] as { text: string }).text;
    expect(text).toContain('On disk at: /Users/b/Downloads/doc.pdf');
  });

  it('replaces the placeholder with extracted text and drops the path', () => {
    const prepared: PreparedAttachment = {
      id: 'a1',
      extractedText: 'the real contract text',
      extractedBy: 'tika__Extract_Text_from_Document',
    };
    const text = (fileToContentParts(pdfFile, prepared)[0] as { text: string }).text;
    expect(text).toContain('the real contract text');
    expect(text).toContain('tika__Extract_Text_from_Document');
    expect(text).not.toContain('On disk at:');
  });

  it('sends OCR text alongside the image, image first', () => {
    const parts = fileToContentParts(imgFile, {
      id: 'a1',
      extractedText: 'scanned words',
      extractedBy: 'ocr__recognize',
    });
    expect(parts).toHaveLength(2);
    expect(parts[0].type).toBe('image_url');
    expect((parts[1] as { text: string }).text).toContain('scanned words');
  });

  it('reports an extraction failure as a fact', () => {
    const text = (fileToContentParts(pdfFile, { id: 'a1', error: 'server disconnected' })[0] as { text: string }).text;
    expect(text).toContain('Extraction failed: server disconnected.');
  });

  it('announces where an image lives on disk, beside the image part', () => {
    const parts = fileToContentParts(imgFile, { id: 'a', localPath: '/tmp/cat.png' });
    expect(parts).toHaveLength(2);
    expect(parts[0].type).toBe('image_url');
    expect((parts[1] as { text: string }).text).toContain('On disk at: /tmp/cat.png');
  });

  it('adds no text part for an image without a known path', () => {
    expect(fileToContentParts(imgFile, { id: 'a' })).toHaveLength(1);
  });

  it('puts the path on the OCR part instead of a third part', () => {
    const parts = fileToContentParts(imgFile, { id: 'a', localPath: '/tmp/cat.png', extractedText: 'hi' });
    expect(parts).toHaveLength(2);
    expect((parts[1] as { text: string }).text).toContain('On disk at: /tmp/cat.png');
  });

  it('never issues an instruction to the model', () => {
    const cases: Array<[FileData, PreparedAttachment | undefined]> = [
      [pdfFile, undefined],
      [pdfFile, { id: 'a', localPath: '/tmp/doc.pdf' }],
      [binFile, { id: 'a', localPath: '/tmp/blob.bin', error: 'no handler' }],
      [txtFile, { id: 'a', localPath: '/tmp/notes.txt' }],
      [imgFile, { id: 'a', localPath: '/tmp/cat.png' }],
    ];
    const forbidden = /\bcall it\b|\bcall them\b|\byou (?:should|must|may|can)\b|if you have a tool|\bplease\b/i;
    for (const [file, prepared] of cases) {
      for (const part of fileToContentParts(file, prepared)) {
        if (part.type === 'text') expect(part.text).not.toMatch(forbidden);
      }
    }
  });

  it('passes a long text file through whole; the context window does the fitting', () => {
    const big: FileData = { name: 'huge.log', mimeType: 'text/plain', data: enc('x'.repeat(20000)) };
    const text = (fileToContentParts(big, { id: 'a1', localPath: '/tmp/huge.log' })[0] as { text: string }).text;
    expect(text).not.toContain('truncated');
    expect(text).toContain('x'.repeat(20000));
  });
});

describe('truncateForModel', () => {
  it('leaves short text alone', () => {
    expect(truncateForModel('short', 100)).toBe('short');
  });

  it('says the file on disk is complete when the kept head names its path', () => {
    const text = `[File: a.txt — text/plain, 9 B]\nOn disk at: /tmp/a.txt\n${'x'.repeat(100)}`;
    expect(truncateForModel(text, 60)).toContain('; the file on disk is complete]');
    expect(truncateForModel('x'.repeat(100), 60)).not.toContain('on disk');
  });

  it('marks how much was cut', () => {
    expect(truncateForModel('abcdefghij', 4)).toBe('abcd\n…[truncated 6 of 10 chars]');
  });
});

describe('buildContentParts', () => {
  it('returns the plain string when there are no files', () => {
    expect(buildContentParts('hello')).toBe('hello');
    expect(buildContentParts('hello', [])).toBe('hello');
    expect(buildContentParts('hello', undefined)).toBe('hello');
  });

  it('puts the text part first, then file parts', () => {
    const parts = buildContentParts('describe', [imgFile, txtFile]) as Array<{ type: string; text?: string }>;
    expect(parts[0]).toEqual({ type: 'text', text: 'describe' });
    expect(parts[1]).toEqual({
      type: 'image_url',
      image_url: { url: `data:image/png;base64,${uint8ToBase64(enc('img-bytes'))}` },
    });
    expect(parts[2].text).toContain('hello file');
  });

  it('omits an empty text part', () => {
    expect(buildContentParts('', [imgFile])).toEqual([
      { type: 'image_url', image_url: { url: `data:image/png;base64,${uint8ToBase64(enc('img-bytes'))}` } },
    ]);
    const md = buildContentParts('   ', [mdFile]) as Array<{ type: string; text: string }>;
    expect(md).toHaveLength(1);
    expect(md[0].text).toContain('# Title');
  });

  it('returns parts — not a bare string — when a binary is the only attachment', () => {
    const parts = buildContentParts('only pdf', [pdfFile]) as Array<{ type: string; text: string }>;
    expect(Array.isArray(parts)).toBe(true);
    expect(parts[0].text).toBe('only pdf');
    expect(parts[1].text).toContain('doc.pdf');

    const noText = buildContentParts('', [pdfFile]) as Array<{ type: string; text: string }>;
    expect(noText).toHaveLength(1);
    expect(noText[0].text).toContain('doc.pdf');
  });

  it('applies prepared data by attachment id, not by position', () => {
    const prepared = new Map<string, PreparedAttachment>([
      ['id-pdf', { id: 'id-pdf', extractedText: 'extracted!', extractedBy: 'tika__X' }],
    ]);
    const parts = buildContentParts('q', [txtFile, pdfFile], prepared, [null, 'id-pdf']) as Array<{
      type: string;
      text: string;
    }>;
    expect(parts[2].text).toContain('extracted!');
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
    // 'a-pdf' had no blob, so it contributes nothing — the image survives.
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

  it('keeps a prior-turn binary addressable — filename, mime and path survive', async () => {
    const prepared = new Map<string, PreparedAttachment>([
      ['a1', { id: 'a1', localPath: '/Users/b/Downloads/x.pdf' }],
    ]);
    const result = (await buildStoredContentParts(
      { content: 'with pdf', attachments: [meta('a1', 'x.pdf', 'application/pdf')] },
      async () => ({ data: enc('%PDF'), mime: 'application/pdf' }),
      prepared,
    )) as Array<{ type: string; text: string }>;
    expect(Array.isArray(result)).toBe(true);
    expect(result[1].text).toContain('x.pdf');
    expect(result[1].text).toContain('application/pdf');
    expect(result[1].text).toContain('On disk at: /Users/b/Downloads/x.pdf');
  });
});

describe('IMAGE_TOKEN_ESTIMATE', () => {
  it('is a fixed positive budget value', () => {
    expect(IMAGE_TOKEN_ESTIMATE).toBeGreaterThan(0);
  });
});