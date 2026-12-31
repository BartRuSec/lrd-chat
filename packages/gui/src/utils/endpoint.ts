import type { EndpointErrorKind } from '../types';

/**
 * Pure, side-effect-free endpoint helpers.
 *
 * Ownership boundary: this module is NOT the authoritative error-categorization
 * owner — that lives in the IPC handler (`ai:testConnection`). It only owns
 * (a) URL-format validation — shared with the main process through
 * `@lrd-chat/shared/endpoint` (re-exported here so existing imports keep working) —
 * and (b) formatting a *received* `errorKind` into a human-readable string.
 * It never inspects HTTP status.
 */

export { isValidUrlFormat } from '@lrd-chat/shared/endpoint';

/** Trim trailing slashes so `<base>/models` doesn't become `<base>//models`. */
export const normalizeEndpoint = (raw: string): string => (raw || '').replace(/\/+$/, '');

/**
 * The text for a failed connection check. Only an `auth-required` result carries a
 * main-process `message` (an unresolvable API key expression — variable name / path,
 * never a value); every other kind is formatted from its `errorKind` alone.
 */
export const describeCheckFailure = (result: { errorKind?: EndpointErrorKind; message?: string }): string | undefined =>
  result.errorKind === 'auth-required' && result.message ? result.message : result.errorKind ? formatEndpointError(result.errorKind) : undefined;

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
