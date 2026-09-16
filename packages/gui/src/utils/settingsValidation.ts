import { isValidUrlFormat, normalizeEndpoint } from './endpoint';

/** Per-field validation flags used to render the red border. */
export interface FieldErrors {
  endpoint: boolean;
  maxTokens: boolean;
}

/** Endpoint is valid iff it normalizes to a parseable absolute http(s) URL. */
export const validateEndpoint = (raw: string): boolean =>
  isValidUrlFormat(normalizeEndpoint(raw));

/** maxTokens is valid iff it parses to an integer >= 1 — there is no upper
 *  bound; the model/backend decides what it can actually produce.
 *  (NaN / empty / 0 / negative / non-integer ⇒ false). */
export const isValidMaxTokens = (value: number | string): boolean => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1;
};

/** Validate all guarded fields. `allValid` gates the whole save; `errors`
 *  drives the per-field red borders. */
export const validateAllSettings = (
  endpoint: string,
  maxTokens: number | string,
): { allValid: boolean; errors: FieldErrors } => {
  const errors: FieldErrors = {
    endpoint: !validateEndpoint(endpoint),
    maxTokens: !isValidMaxTokens(maxTokens),
  };
  return { allValid: errors.endpoint === false && errors.maxTokens === false, errors };
};