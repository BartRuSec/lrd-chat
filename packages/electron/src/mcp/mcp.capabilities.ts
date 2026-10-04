import type { McpServerStatus } from '../types.js';

/** A tool that takes a file path, as detected from its schema + description. */
export interface DetectedTool {
  serverId: string;
  serverName: string;
  toolName: string;
  /** inputSchema property that receives the input file path. */
  pathArg: string;
  /** A second path-ish property the tool writes its output to, if any. */
  outputArg?: string;
  kind: 'extract' | 'ocr' | 'convert' | 'unknown';
  /** Format tokens mined from the description (`pdf`, `docx`, …). */
  formatHints: Set<string>;
  /** The tool advertises broad format coverage ("supports 1000+ formats"). */
  generalist: boolean;
}

interface SchemaProperty {
  type?: string;
  description?: string;
  security?: string;
}

const PATH_NAME = /input_?file|file_?path|source|document|image|path|uri/i;
const OUTPUT_NAME = /output|dest|target|save|out_?file/i;
const EXTRACT_WORDS = /extract|read|parse|text|content/i;
const OCR_WORDS = /\bocr\b|recognize|scan|handwrit/i;
const CONVERT_WORDS = /convert|transform|render|export/i;

/** Format tokens worth matching a file against, mined from a description. */
const FORMAT_TOKENS = [
  'pdf', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'html', 'htm', 'rtf', 'odt', 'ods',
  'epub', 'csv', 'tsv', 'txt', 'md', 'markdown', 'json', 'xml', 'yaml',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tiff', 'heic', 'zip',
];

const properties = (schema: Record<string, unknown> | undefined): Record<string, SchemaProperty> =>
  (schema?.properties as Record<string, SchemaProperty> | undefined) ?? {};

const requiredNames = (schema: Record<string, unknown> | undefined): string[] =>
  Array.isArray(schema?.required) ? (schema.required as string[]) : [];

/**
 * The property that should receive the input file path.
 *
 * `security: 'filepath'` is the strongest signal — `mcp-wrapper` emits it
 * natively and Apache Tika's `Extract_Text_from_Document` carries it on
 * `input_file_path`. Name and type matching are the fallbacks.
 */
export const detectPathArg = (schema: Record<string, unknown> | undefined): string | undefined => {
  const props = properties(schema);
  const names = Object.keys(props);
  const secure = names.find((n) => props[n]?.security === 'filepath' && !OUTPUT_NAME.test(n));
  if (secure) return secure;
  const byName = names.find(
    (n) => props[n]?.type === 'string' && PATH_NAME.test(n) && !OUTPUT_NAME.test(n),
  );
  if (byName) return byName;
  return names.find((n) => props[n]?.type === 'string' && requiredNames(schema).includes(n));
};

/** The property a tool writes its result to, when it has one. */
export const detectOutputArg = (
  schema: Record<string, unknown> | undefined,
  pathArg?: string,
): string | undefined => {
  const props = properties(schema);
  return Object.keys(props).find(
    (n) => n !== pathArg && props[n]?.type === 'string' && OUTPUT_NAME.test(n),
  );
};

const classify = (text: string): DetectedTool['kind'] => {
  if (OCR_WORDS.test(text)) return 'ocr';
  if (EXTRACT_WORDS.test(text)) return 'extract';
  if (CONVERT_WORDS.test(text)) return 'convert';
  return 'unknown';
};

const mineFormats = (text: string): Set<string> => {
  const lower = text.toLowerCase();
  return new Set(FORMAT_TOKENS.filter((token) => new RegExp(`\\b${token}\\b`).test(lower)));
};

/**
 * Indexes every tool of every connected, enabled server that looks like it can
 * take a file. Purely descriptive — it makes no call and reaches no network.
 */
export const detectTools = (
  statuses: McpServerStatus[],
  configs: Array<{ id: string; name: string; enabled: boolean; allowAttachments?: boolean }>,
): DetectedTool[] => {
  const byId = new Map(configs.map((c) => [c.id, c]));
  const detected: DetectedTool[] = [];

  for (const status of statuses) {
    const config = byId.get(status.serverId);
    // A server the user excluded from attachment handling contributes
    // nothing — its tools stay available to the model, just not to the
    // pre-send file pass.
    if (!config?.enabled || config.allowAttachments === false) continue;
    if (status.status !== 'connected') continue;

    for (const tool of status.tools ?? []) {
      const pathArg = detectPathArg(tool.inputSchema);
      if (!pathArg) continue;
      const text = `${tool.name} ${tool.description ?? ''}`;
      detected.push({
        serverId: status.serverId,
        serverName: config.name,
        toolName: tool.name,
        pathArg,
        outputArg: detectOutputArg(tool.inputSchema, pathArg),
        kind: classify(text),
        formatHints: mineFormats(tool.description ?? ''),
        generalist: /\d{2,}\+?\s*(?:file\s*)?formats|any file|all formats/i.test(text),
      });
    }
  }
  return detected;
};

/** The extension a MIME type implies, for matching against format hints. */
const mimeTokens = (mimeType: string, filename: string): string[] => {
  const tokens: string[] = [];
  const subtype = mimeType.split('/')[1] ?? '';
  if (subtype) {
    tokens.push(subtype);
    // `vnd.openxmlformats-…-wordprocessingml.document` → nothing useful, so
    // the extension below carries these.
    const short = subtype.split('.').pop();
    if (short) tokens.push(short);
  }
  const dot = filename.lastIndexOf('.');
  if (dot >= 0) tokens.push(filename.slice(dot + 1).toLowerCase());
  return tokens;
};

const KIND_PRIORITY: Record<DetectedTool['kind'], number> = {
  extract: 0,
  ocr: 1,
  convert: 2,
  unknown: 3,
};

/**
 * Picks the tool to run on one file before it reaches the model.
 *
 * A tool naming the file's own format wins; a declared generalist (Tika's
 * "supports 1000+ file formats") is the fallback. A tool with an `outputArg`
 * is deprioritised: we want the text back in the response, not written to a
 * file the model then has to read.
 */
export const selectHandler = (
  mimeType: string,
  filename: string,
  tools: DetectedTool[],
): DetectedTool | undefined => {
  const isImage = mimeType.startsWith('image/');
  const tokens = mimeTokens(mimeType, filename);

  const candidates = tools.filter((tool) => {
    if (tool.kind === 'unknown') return false;
    // Only an OCR-ish tool has any business with an image.
    if (isImage && tool.kind !== 'ocr') return false;
    if (!isImage && tool.kind === 'ocr') return false;
    return true;
  });

  const score = (tool: DetectedTool): number => {
    const named = tokens.some((t) => tool.formatHints.has(t));
    if (named) return 0;
    if (tool.generalist) return 1;
    return 2;
  };

  return [...candidates].sort((a, b) => {
    const byScore = score(a) - score(b);
    if (byScore !== 0) return byScore;
    const byOutput = Number(Boolean(a.outputArg)) - Number(Boolean(b.outputArg));
    if (byOutput !== 0) return byOutput;
    const byKind = KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind];
    if (byKind !== 0) return byKind;
    return a.toolName.localeCompare(b.toolName);
  })[0];
};
