/**
 * Synchronous URL-format guard shared by both processes — returns true only
 * for a parseable absolute http(s) URL. The main process runs it as the first
 * gate of the connection check (an invalid endpoint must never reach fetch);
 * the GUI runs it inline on the endpoint field / at save.
 */
export const isValidUrlFormat = (raw: string): boolean => {
  if (!raw || typeof raw !== 'string') return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:';
};
