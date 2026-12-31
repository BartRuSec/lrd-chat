import { defineEvents } from '@lrd-chat/shared/ipc';
import { parseExpression } from '@lrd-chat/shared/secretExpression';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

/**
 * Entry point — resolves an API key that is either a literal secret or an
 * explicit expression (`${env:NAME}` / `${file:path}`). See `AGENTS.md`.
 *
 * The literal `apiKey` is returned untouched and NEVER parsed; only the
 * separate `apiKeyExpression` field is interpreted. The resolved value is
 * returned to main-process callers only — nothing here logs it, and no IPC
 * channel returns it.
 */

export interface ApiKeySource {
  apiKey?: string;
  apiKeyExpression?: string;
}

const expandHome = (p: string): string => {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
};

/** Reads the expression's source and returns its (trimmed) value; throws a short reason (never the value) on failure. */
const readExpression = async (expression: string): Promise<string> => {
  const parsed = parseExpression(expression);
  if ('error' in parsed) throw new Error(`invalid expression — ${parsed.error}`);
  if (parsed.kind === 'env') {
    const value = process.env[parsed.name]?.trim();
    if (!value) throw new Error(`environment variable ${parsed.name} is not set`);
    return value;
  }
  const filePath = expandHome(parsed.path);
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new Error(code === 'ENOENT' ? `file not found: ${filePath}` : `cannot read file ${filePath} (${code ?? 'error'})`);
  }
  const value = raw.trim();
  if (!value) throw new Error(`file is empty: ${filePath}`);
  return value;
};

/**
 * The key to send: the expression's value when `apiKeyExpression` is set
 * (it wins over `apiKey`), otherwise the literal `apiKey` (or `undefined`).
 * Resolved on every call so rotating the file/variable needs no edit.
 */
export const resolveApiKey = async ({ apiKey, apiKeyExpression }: ApiKeySource): Promise<string | undefined> => {
  if (!apiKeyExpression?.trim()) return apiKey || undefined;
  try {
    return await readExpression(apiKeyExpression);
  } catch (error) {
    throw new Error(`Failed to resolve API key expression: ${error instanceof Error ? error.message : String(error)}`);
  }
};

export type ExpressionCheck = { ok: true } | { ok: false; reason: string };

/** Whether an expression currently resolves — the reason on failure, never the value. */
export const checkExpression = async (expression: string): Promise<ExpressionCheck> => {
  try {
    await readExpression(expression);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
};

export const SECRETS_EVENTS = defineEvents([
  { channel: 'secrets:checkExpression', handler: checkExpression, errorContext: 'check API key expression' },
]);
