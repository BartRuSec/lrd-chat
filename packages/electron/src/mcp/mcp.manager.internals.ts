import type { McpServer } from '../types.js';
import { parseCommandLine } from '@lrd-chat/shared/commandLine';
import { MCP_TOOL_RESULT_CAP } from '@lrd-chat/shared/constants';

/**
 * Private helpers for `mcp.manager.ts` — connect-error wording, a promise
 * timeout wrapper, and tool-result formatting. Each is used only by the
 * manager; split out here (rather than inlined) purely because `manager.ts`
 * is already at the ~300-line budget on its own, not because these three
 * share one concept — they don't, which is why this is named after their
 * one consumer rather than a generic "utils".
 */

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

/**
 * Races `promise` against a timer. Rejects with an `Error`
 * (`"${label} timed out after ${ms}ms"`) when the timer fires first.
 * The timer is cleared on settlement — no handle leak.
 */
export const withTimeout = <T>(promise: Promise<T>, ms: number, label: string): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
};

interface ToolResultContentBlock {
  type: string;
  text?: string;
}

interface ToolResultLike {
  content: ToolResultContentBlock[];
  isError?: boolean;
}

/**
 * Converts an MCP `CallToolResult` into a plain string for the model
 * context. Text blocks are joined with newlines, error results are
 * prefixed with `[Tool error]`, and the output is capped at
 * `MCP_TOOL_RESULT_CAP` characters (with a `[... truncated ...]` marker).
 */
export const formatToolResult = (result: ToolResultLike): string => {
  const parts = result.content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string);
  let text = parts.length > 0 ? parts.join('\n') : '(no output)';
  if (result.isError) text = `[Tool error] ${text}`;
  if (text.length > MCP_TOOL_RESULT_CAP) {
    text = `${text.slice(0, MCP_TOOL_RESULT_CAP)}[... truncated ...]`;
  }
  return text;
};
