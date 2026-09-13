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

/**
 * Map one file to a content part: images become `image_url` data-URL parts
 * (requires a vision-capable model), text-like files are embedded as a
 * labeled text part, anything else is not sent (returns null).
 */
export function fileToContentPart(file: FileData): ChatContentPart | null {
  if (file.mimeType.startsWith('image/')) {
    return { type: 'image_url', image_url: { url: toDataUrl(file) } };
  }
  if (isTextLikeMime(file.mimeType)) {
    const fileText = new TextDecoder().decode(file.data);
    return { type: 'text', text: `[File: ${file.name}]\n${fileText}` };
  }
  return null;
}

/**
 * Build chat-completions content for a message with attachments.
 * No sendable attachments → the plain string (wire format unchanged).
 * Images → image_url data-URL parts; text-like files (text/*, json, xml,
 * yaml, …) → embedded text parts; other file types are ignored.
 */
export function buildContentParts(text: string, files?: FileData[]): string | ChatContentPart[] {
  if (!files || files.length === 0) return text;
  const parts: ChatContentPart[] = [];
  for (const file of files) {
    const part = fileToContentPart(file);
    if (part) parts.push(part);
  }
  if (parts.length === 0) return text;
  if (text.trim() !== '') parts.unshift({ type: 'text', text });
  return parts;
}

/**
 * Rebuild the content of a persisted message from its stored attachments.
 * The model is stateless, so prior turns' attachments must be resent in the
 * history. A missing or unreadable attachment is skipped; when nothing
 * survives the message falls back to its plain text.
 */
export async function buildStoredContentParts(
  message: { content: string; attachments?: Array<{ id: string; filename: string; mimeType: string }> },
  getFile: (attachmentId: string) => Promise<{ data: Uint8Array; mime: string } | null>,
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
    const part = fileToContentPart({ name: meta.filename, mimeType: meta.mimeType, data: stored.data });
    if (part) parts.push(part);
  }
  if (parts.length === 0) return message.content;
  if (message.content.trim() !== '') parts.unshift({ type: 'text', text: message.content });
  return parts;
}
