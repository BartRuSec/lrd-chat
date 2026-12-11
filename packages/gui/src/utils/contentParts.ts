import type { ChatContentPart, FileData } from '../types';

/**
 * Flat per-image token estimate used by the context-window budget. The
 * chars/4 text heuristic is meaningless for a base64 blob, so each image
 * part is counted as a fixed value approximating typical vision-model
 * tokenization.
 */
export const IMAGE_TOKEN_ESTIMATE = 1000;

const TEXT_MIME_EXACT = new Set([
  'application/json',
  'application/x-ndjson',
  'application/xml',
  'application/yaml',
  'application/x-yaml',
  'application/javascript',
  'application/typescript',
  'application/x-sh',
]);

export const isTextLikeMime = (mimeType: string): boolean => {
  const mime = mimeType.toLowerCase();
  return mime.startsWith('text/') || TEXT_MIME_EXACT.has(mime);
};

export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

/**
 * What the main process was able to work out about one attachment before the
 * request is built: text an MCP tool extracted from it, where the file lives
 * on disk, or why neither is available. Injected as a plain map so this
 * module stays a pure renderer-side util while MCP lives in the main process.
 */
export interface PreparedAttachment {
  id: string;
  /** Text extracted by an MCP tool; uncapped, truncated at composition time. */
  extractedText?: string;
  /** Qualified name of the tool that produced `extractedText`. */
  extractedBy?: string;
  /** Absolute path of the file on disk. */
  localPath?: string;
  /** Human-readable reason extraction did not happen or failed. */
  error?: string;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return btoa(binary);
}

export function toDataUrl(file: FileData): string {
  return `data:${file.mimeType};base64,${uint8ToBase64(file.data)}`;
}

const ON_DISK_MARKER = '\nOn disk at: ';

/**
 * Truncates with a visible marker so the model knows content was cut. When the
 * kept head carries an `On disk at:` line (see `fileToContentParts`), the
 * marker says the file on disk is complete.
 */
export const truncateForModel = (text: string, cap: number): string => {
  if (text.length <= cap) return text;
  const head = text.slice(0, cap);
  const onDisk = head.includes(ON_DISK_MARKER) ? '; the file on disk is complete' : '';
  return `${head}\n…[truncated ${text.length - cap} of ${text.length} chars${onDisk}]`;
};

/**
 * The line that tells the model where a file is. Facts only — no verbs and no
 * suggested operations: whether a tool gets used follows from the user's own
 * prompt, not from anything this app implies. Omitted when no path is known.
 */
const pathLine = (prepared?: PreparedAttachment): string =>
  prepared?.localPath ? `\nOn disk at: ${prepared.localPath}` : '';

/**
 * Maps one file to chat-completions content parts. **Never returns an empty
 * array** — an attachment the model cannot read inline is still announced, so
 * the model can say what it received instead of reporting no attachment at
 * all. Images may yield two parts (the image plus OCR text).
 */
export function fileToContentParts(
  file: FileData,
  prepared?: PreparedAttachment,
): ChatContentPart[] {
  const size = formatBytes(file.data.byteLength);
  const failure = prepared?.error ? ` Extraction failed: ${prepared.error}.` : '';

  if (file.mimeType.startsWith('image/')) {
    const parts: ChatContentPart[] = [{ type: 'image_url', image_url: { url: toDataUrl(file) } }];
    if (prepared?.extractedText) {
      parts.push({
        type: 'text',
        text: `[Image: ${file.name} — text extracted via ${prepared.extractedBy ?? 'a tool'}]${pathLine(prepared)}\n${prepared.extractedText}`,
      });
    } else if (prepared?.localPath) {
      // The model sees the pixels but a tool needs a path to act on the file.
      parts.push({
        type: 'text',
        text: `[Image: ${file.name} — ${file.mimeType}, ${size}]${pathLine(prepared)}`,
      });
    }
    return parts;
  }

  if (isTextLikeMime(file.mimeType)) {
    const decoded = new TextDecoder().decode(file.data);
    return [
      {
        type: 'text',
        text: `[File: ${file.name} — ${file.mimeType}, ${size}]${pathLine(prepared)}\n${decoded}`,
      },
    ];
  }

  if (prepared?.extractedText) {
    return [
      {
        type: 'text',
        text: `[File: ${file.name} — ${file.mimeType}, ${size}. Text extracted via ${prepared.extractedBy ?? 'a tool'}]${pathLine(prepared)}\n${prepared.extractedText}`,
      },
    ];
  }

  return [
    {
      type: 'text',
      text: `[Attachment: ${file.name} — ${file.mimeType}, ${size}.\nContent not included in this message.${failure}${pathLine(prepared)}]`,
    },
  ];
}

/**
 * Build chat-completions content for a message with attachments.
 *
 * Wire format: with attachments the result is always a content-parts array,
 * because every attachment now produces at least one part. Only a message
 * with no attachments stays a plain string.
 */
export function buildContentParts(
  text: string,
  files?: FileData[],
  prepared?: Map<string, PreparedAttachment>,
  attachmentIds?: Array<string | null>,
): string | ChatContentPart[] {
  if (!files || files.length === 0) return text;
  const parts: ChatContentPart[] = [];
  files.forEach((file, index) => {
    const id = attachmentIds?.[index];
    parts.push(...fileToContentParts(file, id ? prepared?.get(id) : undefined));
  });
  if (parts.length === 0) return text;
  if (text.trim() !== '') parts.unshift({ type: 'text', text });
  return parts;
}

/**
 * Rebuild the content of a persisted message from its stored attachments.
 * The model is stateless, so prior turns' attachments must be resent in the
 * history — including the placeholder and path of a binary it could not read,
 * which is what lets a later "use Tika on that file" still resolve.
 */
export async function buildStoredContentParts(
  message: { content: string; attachments?: Array<{ id: string; filename: string; mimeType: string }> },
  getFile: (attachmentId: string) => Promise<{ data: Uint8Array; mime: string } | null>,
  prepared?: Map<string, PreparedAttachment>,
): Promise<string | ChatContentPart[]> {
  const parts: ChatContentPart[] = [];
  for (const meta of message.attachments ?? []) {
    let stored: { data: Uint8Array; mime: string } | null;
    try {
      stored = await getFile(meta.id);
    } catch {
      stored = null;
    }
    if (!stored) continue;
    parts.push(
      ...fileToContentParts(
        { name: meta.filename, mimeType: meta.mimeType, data: stored.data },
        prepared?.get(meta.id),
      ),
    );
  }
  if (parts.length === 0) return message.content;
  if (message.content.trim() !== '') parts.unshift({ type: 'text', text: message.content });
  return parts;
}
