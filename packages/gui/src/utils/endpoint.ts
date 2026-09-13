import type { EndpointErrorKind } from '../types';

/**
 * Pure, side-effect-free endpoint helpers.
 *
 * Ownership boundary: this module is NOT the authoritative error-categorization
 * owner — that lives in the IPC handler (`ai:testConnection`). It only owns
 * (a) synchronous URL-format validation and (b) formatting a *received*
 * `errorKind` into a human-readable string. It never inspects HTTP status.
 */

/**
 * Synchronous URL-format guard (GUI-owned validation, F1). Returns true only
 * for a parseable absolute http(s) URL. Used inline on the field / at save.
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

/** Trim trailing slashes so `<base>/models` doesn't become `<base>//models`. */
export const normalizeEndpoint = (raw: string): string => (raw || '').replace(/\/+$/, '');

/**
 * Format a RECEIVED errorKind into a human string (display-only). Never
 * performs HTTP/status categorization. The output must never contain the API
 * key — there is no placeholder for it anywhere below (NF6 credential safety).
 */
export const formatEndpointError = (kind: EndpointErrorKind): string => {
  switch (kind) {
    case 'invalid-url':
      return 'Invalid endpoint URL. Enter a valid http(s) URL, e.g. http://localhost:8000/v1';
    case 'unreachable':
      return 'AI endpoint is not reachable. Check the URL and that the server is running.';
    case 'not-compatible':
      return 'The endpoint responded but does not look like a compatible API.';
    case 'auth-required':
      return 'The endpoint requires an API key / bearer token. Enter credentials above.';
    default:
      return 'Could not connect to the AI endpoint. Please check your settings.';
  }
};
