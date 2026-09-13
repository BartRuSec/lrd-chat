import type { NewMcpServerInput } from '../types';
import { isValidUrlFormat } from './endpoint';

/** Validation outcome for the Add MCP Server dialog. */
export interface McpValidationResult {
  valid: boolean;
  errors: { name?: string; command?: string; url?: string };
}

/**
 * Pure validation for MCP server input. The dialog calls this on submit;
 * the store does NOT validate — the IPC handler is the authoritative owner
 * (matching the settings pattern).
 *
 * Rules:
 * - `name`: required, 1–64 chars (trimmed)
 * - `type === 'stdio'`: `command` required, non-empty after trim
 * - `type === 'http'`: `url` required, valid URL format
 */
export const validateMcpServerInput = (input: NewMcpServerInput): McpValidationResult => {
  const errors: { name?: string; command?: string; url?: string } = {};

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

  return { valid: Object.keys(errors).length === 0, errors };
};
