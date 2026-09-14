import type { McpServer } from '../types.js';
import { parseCommandLine } from './parseCommandLine.js';

/**
 * Turns a raw connect failure into user-facing text. `ENOENT` (the #1 stdio
 * failure — the command is not on the PATH of the Electron process) and
 * `EACCES` get self-explanatory messages that name the executable and say
 * what to do; everything else (timeouts, transport errors, plain `Error`s,
 * non-Error values) passes through unchanged.
 */
export const describeMcpConnectError = (error: unknown, config: McpServer): string => {
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
  const executable = parseCommandLine(config.command ?? '')[0] ?? (config.command ?? '').trim();
  if (code === 'ENOENT' || /spawn\s+\S+\s+ENOENT/.test(message)) {
    return `Command not found: ${executable}. Check that it is installed and available on PATH, or use its absolute path (e.g. /Users/<you>/.local/bin/<name>).`;
  }
  if (code === 'EACCES' || /spawn\s+\S+\s+EACCES/.test(message)) {
    return `Permission denied for command: ${executable}.`;
  }
  return message;
};
