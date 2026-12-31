/**
 * The subset of `NewMcpServerInput` this module validates. A structural
 * interface (not imported from either package's `types.ts`) so this module
 * has no cross-package dependency — both packages' `NewMcpServerInput` are
 * structurally assignable to it.
 */
export interface NewMcpServerInputLike {
  name: string;
  type: 'stdio' | 'http';
  command?: string;
  url?: string;
  maxToolCalls?: number;
  timeout?: number;
  tlsTrust?: string;
  pinnedKeySha256?: string;
  apiKeyExpression?: string;
  disabledTools?: string[];
}

/** Validation outcome for the Add MCP Server dialog (and the IPC handlers). */
export interface McpValidationResult {
  valid: boolean;
  errors: { name?: string; command?: string; url?: string; maxToolCalls?: string; timeout?: string; tlsTrust?: string; pinnedKeySha256?: string; apiKeyExpression?: string; disabledTools?: string };
}

import { parseExpression } from './secretExpression.js';

/**
 * Synchronous URL-format guard: true only for a parseable absolute http(s)
 * URL. A small inline copy of `packages/gui/src/utils/endpoint.ts`'s
 * `isValidUrlFormat` — kept local rather than imported so this module has no
 * cross-package dependency (matches this repo's existing convention of
 * duplicating small pure helpers across packages, e.g. the `McpServer` type).
 */
const isValidUrlFormat = (raw: string): boolean => {
  if (!raw || typeof raw !== 'string') return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:';
};

/**
 * Pure validation for MCP server input. The dialog calls this on submit
 * (both Visual and JSON-paste save paths); the `mcp:add`/`mcp:update` IPC
 * handlers call it too, since a pasted/imported JSON body is a less-trusted
 * input source than the hand-typed form.
 *
 * Rules:
 * - `name`: required, 1–64 chars (trimmed)
 * - `type === 'stdio'`: `command` required, non-empty after trim
 * - `type === 'http'`: `url` required, valid URL format
 * - `maxToolCalls`: optional; when present, 0 (unlimited) or a positive integer
 * - `timeout`: optional; when present, a positive integer (0 has no meaning for a duration)
 * - `tlsTrust` (http only): optional; `'system'` or `'pinned'`
 * - `pinnedKeySha256` (http only): optional; when present, 64 hex characters
 * - `apiKeyExpression` (http only): optional; when non-empty, must be `${env:NAME}` / `${file:path}`
 * - `disabledTools`: optional; when present, an array of strings
 */
export const validateMcpServerInput = (input: NewMcpServerInputLike): McpValidationResult => {
  const errors: McpValidationResult['errors'] = {};

  const name = input.name.trim();
  if (!name) {
    errors.name = 'Name is required';
  } else if (name.length > 64) {
    errors.name = 'Name must be 64 characters or fewer';
  }

  if (input.type === 'stdio') {
    if (!input.command || !input.command.trim()) {
      errors.command = 'Command is required';
    }
  } else if (input.type === 'http') {
    const url = (input.url ?? '').trim();
    if (!url) {
      errors.url = 'URL is required';
    } else if (!isValidUrlFormat(url)) {
      errors.url = 'URL is not a valid URL';
    }
  }

  // The dialog parses the field itself and never sends an invalid number;
  // this guards any other caller (defensive, pure).
  if (
    input.maxToolCalls !== undefined &&
    (!Number.isInteger(input.maxToolCalls) || input.maxToolCalls < 0)
  ) {
    errors.maxToolCalls = 'Tool call limit must be 0 (unlimited) or a positive integer';
  }

  if (input.timeout !== undefined && (!Number.isInteger(input.timeout) || input.timeout <= 0)) {
    errors.timeout = 'Timeout must be a positive integer (milliseconds)';
  }

  if (input.type === 'http') {
    if (input.tlsTrust !== undefined && input.tlsTrust !== 'system' && input.tlsTrust !== 'pinned') {
      errors.tlsTrust = 'Certificate trust must be "system" or "pinned"';
    }
    if (input.pinnedKeySha256 !== undefined && !/^[0-9a-f]{64}$/i.test(input.pinnedKeySha256)) {
      errors.pinnedKeySha256 = 'Pinned key must be a SHA-256 hash (64 hex characters)';
    }
    if (input.apiKeyExpression && (typeof input.apiKeyExpression !== 'string' || 'error' in parseExpression(input.apiKeyExpression))) {
      errors.apiKeyExpression = 'API key expression must be ${env:NAME} or ${file:/path}';
    }
  }

  if (input.disabledTools !== undefined && !(Array.isArray(input.disabledTools) && input.disabledTools.every((t) => typeof t === 'string'))) {
    errors.disabledTools = 'Disabled tools must be a list of tool names';
  }

  return { valid: Object.keys(errors).length === 0, errors };
};
