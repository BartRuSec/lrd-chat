import { MCP_TOOL_RESULT_CAP } from '@lrdchat/constants';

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
