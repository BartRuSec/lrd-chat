import { describe, it, expect } from 'vitest';
import { detectPathArg, detectOutputArg, detectTools, selectHandler } from './mcp.capabilities.js';
import type { McpServerStatus } from '../types.js';

/** The real Apache Tika MCP schemas — the server this feature was built for. */
const tikaExtract = {
  name: 'Extract_Text_from_Document',
  description:
    'Extract plain text content from various document formats (PDF, DOCX, XLSX, PPTX, HTML, etc.) using Apache Tika. Supports 1000+ file formats',
  inputSchema: {
    type: 'object',
    required: ['input_file_path'],
    properties: {
      input_file_path: { type: 'string', security: 'filepath', description: 'Path to the document' },
      encoding: { type: 'string', enum: ['UTF-8', 'ISO-8859-1', 'ASCII'] },
    },
  },
};

const tikaConvert = {
  name: 'Convert_from_Document_to_Text',
  description:
    'Convert to plain text content from various document formats (PDF, DOCX, XLSX, PPTX, HTML, etc.) using Apache Tika. Supports 1000+ file formats and saves as a pure text in ouput file.',
  inputSchema: {
    type: 'object',
    required: ['input_file_path', 'output_file_path'],
    properties: {
      input_file_path: { type: 'string', security: 'filepath' },
      output_file_path: { type: 'string', security: 'filepath' },
    },
  },
};

const ocrTool = {
  name: 'recognize',
  description: 'Run OCR on an image (png, jpg, tiff) and return the recognized text.',
  inputSchema: {
    type: 'object',
    required: ['image_path'],
    properties: { image_path: { type: 'string' } },
  },
};

const status = (serverId: string, tools: unknown[]): McpServerStatus =>
  ({ serverId, status: 'connected', tools } as unknown as McpServerStatus);

const configs = (...ids: string[]) =>
  ids.map((id) => ({ id, name: `Server ${id}`, enabled: true, allowAttachments: true }));

describe('detectPathArg', () => {
  it('prefers a property marked security: filepath', () => {
    expect(detectPathArg(tikaExtract.inputSchema)).toBe('input_file_path');
  });

  it('falls back to a path-like property name', () => {
    expect(detectPathArg({ properties: { image_path: { type: 'string' } } })).toBe('image_path');
    expect(detectPathArg({ properties: { source: { type: 'string' } } })).toBe('source');
  });

  it('falls back to the first required string property', () => {
    expect(
      detectPathArg({ required: ['target'], properties: { target: { type: 'string' } } }),
    ).toBe('target');
  });

  it('never picks the output property as the input', () => {
    expect(detectPathArg(tikaConvert.inputSchema)).toBe('input_file_path');
  });

  it('returns undefined for a tool that takes no file', () => {
    expect(detectPathArg({ properties: { query: { type: 'string' }, limit: { type: 'number' } } })).toBeUndefined();
    expect(detectPathArg(undefined)).toBeUndefined();
  });
});

describe('detectOutputArg', () => {
  it('finds the output path on a converting tool', () => {
    expect(detectOutputArg(tikaConvert.inputSchema, 'input_file_path')).toBe('output_file_path');
  });

  it('is undefined when the tool only reads', () => {
    expect(detectOutputArg(tikaExtract.inputSchema, 'input_file_path')).toBeUndefined();
  });
});

describe('detectTools', () => {
  it('indexes a connected server and mines its format hints', () => {
    const [tool] = detectTools([status('s1', [tikaExtract])], configs('s1'));
    expect(tool).toMatchObject({ serverId: 's1', toolName: 'Extract_Text_from_Document', pathArg: 'input_file_path', kind: 'extract' });
    expect(tool.formatHints.has('pdf')).toBe(true);
    expect(tool.formatHints.has('docx')).toBe(true);
    expect(tool.generalist).toBe(true);
  });

  it('classifies an OCR tool separately', () => {
    const [tool] = detectTools([status('s2', [ocrTool])], configs('s2'));
    expect(tool.kind).toBe('ocr');
  });

  it('ignores disabled servers, disconnected servers and tools taking no file', () => {
    expect(
      detectTools([status('s1', [tikaExtract])], [{ id: 's1', name: 'X', enabled: false }]),
    ).toEqual([]);
    const disconnected = { serverId: 's1', status: 'error', error: 'boom' } as unknown as McpServerStatus;
    expect(detectTools([disconnected], configs('s1'))).toEqual([]);
    const searchTool = { name: 'search', description: 'Search the web', inputSchema: { properties: { query: { type: 'number' } } } };
    expect(detectTools([status('s1', [searchTool])], configs('s1'))).toEqual([]);
  });
});

describe('selectHandler', () => {
  const tools = detectTools([status('s1', [tikaExtract, tikaConvert]), status('s2', [ocrTool])], configs('s1', 's2'));

  it('prefers the reading tool over the one that writes a file', () => {
    const picked = selectHandler('application/pdf', 'doc.pdf', tools);
    // We want the text in the response, not written to a file the model then
    // has to go and read.
    expect(picked?.toolName).toBe('Extract_Text_from_Document');
  });

  it('routes a docx to the document tool, not to OCR', () => {
    const picked = selectHandler(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'umowa.docx',
      tools,
    );
    expect(picked?.toolName).toBe('Extract_Text_from_Document');
  });

  it('routes an image to OCR and never to the document tool', () => {
    expect(selectHandler('image/png', 'scan.png', tools)?.toolName).toBe('recognize');
  });

  it('excludes a server the user barred from attachments', () => {
    // The server stays connected and its tools stay available to the model —
    // it just takes no part in the pre-send file pass.
    const barred = detectTools(
      [status('s1', [tikaExtract, tikaConvert])],
      [{ id: 's1', name: 'Tika', enabled: true, allowAttachments: false }],
    );
    expect(barred).toEqual([]);
    expect(selectHandler('application/pdf', 'doc.pdf', barred)).toBeUndefined();
  });

  it('is deterministic for equally good candidates', () => {
    const picked = Array.from({ length: 5 }, () => selectHandler('application/pdf', 'doc.pdf', tools)?.toolName);
    expect(new Set(picked).size).toBe(1);
  });

  it('falls back to a declared generalist for an unnamed format', () => {
    expect(selectHandler('application/epub+zip', 'book.epub', tools)?.toolName).toBe('Extract_Text_from_Document');
  });
});
