/**
 * Whether a MIME type is text the model can read as-is. Mirrors the
 * renderer-side check in `gui/src/utils/contentParts.ts`; the two packages
 * cannot import from each other.
 */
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
