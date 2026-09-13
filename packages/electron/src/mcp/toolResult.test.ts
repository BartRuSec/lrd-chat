import { describe, it, expect } from 'vitest';
import { MCP_TOOL_RESULT_CAP } from '@lrdchat/constants';
import { formatToolResult } from './toolResult.js';

describe('formatToolResult', () => {
  it('returns the text of a single text block', () => {
    expect(formatToolResult({ content: [{ type: 'text', text: 'hello' }] })).toBe('hello');
  });

  it('joins multiple text blocks with newlines', () => {
    expect(
      formatToolResult({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }),
    ).toBe('a\nb');
  });

  it('prefixes error results with [Tool error]', () => {
    expect(formatToolResult({ content: [{ type: 'text', text: 'boom' }], isError: true })).toBe(
      '[Tool error] boom',
    );
  });

  it('returns (no output) for an empty content array', () => {
    expect(formatToolResult({ content: [] })).toBe('(no output)');
  });

  it('caps output at MCP_TOOL_RESULT_CAP with a truncation marker', () => {
    const text = 'x'.repeat(MCP_TOOL_RESULT_CAP + 100);
    const result = formatToolResult({ content: [{ type: 'text', text }] });
    expect(result).toBe(`${'x'.repeat(MCP_TOOL_RESULT_CAP)}[... truncated ...]`);
  });

  it('skips non-text blocks (e.g. images)', () => {
    expect(
      formatToolResult({
        content: [
          { type: 'image', text: undefined },
          { type: 'text', text: 'kept' },
        ],
      }),
    ).toBe('kept');
  });

  it('skips text blocks without a string text field', () => {
    expect(formatToolResult({ content: [{ type: 'text' }] })).toBe('(no output)');
  });
});
