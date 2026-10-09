import { describe, it, expect, vi, afterEach } from 'vitest';
import type { McpServer } from '../types.js';
import { MCP_TOOL_RESULT_CAP } from '@lrd-chat/shared/constants';
import { describeMcpConnectError, withTimeout, formatToolResult } from './mcp.manager.internals.js';

const stdioConfig = (command: string): McpServer => ({
  id: 'srv-1',
  name: 'My Server',
  type: 'stdio',
  command,
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
});

describe('describeMcpConnectError', () => {
  it('ENOENT (code) → friendly "Command not found" text naming the executable', () => {
    const error = Object.assign(new Error('spawn mcp-wrapper ENOENT'), { code: 'ENOENT' });
    const message = describeMcpConnectError(error, stdioConfig('mcp-wrapper -c x.yaml'));
    expect(message).toMatch(/^Command not found: mcp-wrapper\./);
    expect(message).toContain('absolute path');
  });

  it('ENOENT (message pattern only, no code) → same friendly text', () => {
    const message = describeMcpConnectError(new Error('spawn mcp-wrapper ENOENT'), stdioConfig('mcp-wrapper -c x.yaml'));
    expect(message).toMatch(/^Command not found: mcp-wrapper\./);
    expect(message).toContain('absolute path');
  });

  it('EACCES → "Permission denied" text naming the executable', () => {
    const message = describeMcpConnectError(new Error('spawn x EACCES'), stdioConfig('x --flag'));
    expect(message).toBe('Permission denied for command: x.');
  });

  it('timeout error passes through verbatim', () => {
    const message = describeMcpConnectError(
      new Error('MCP server "X" connection timed out after 15000ms'),
      stdioConfig('x'),
    );
    expect(message).toBe('MCP server "X" connection timed out after 15000ms');
  });

  it('non-Error value and plain Error pass through', () => {
    expect(describeMcpConnectError('boom', stdioConfig('x'))).toBe('boom');
    expect(describeMcpConnectError(new Error('something else'), stdioConfig('x'))).toBe('something else');
  });

  it('empty/whitespace command → no crash, still starts with "Command not found:"', () => {
    const error = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
    expect(describeMcpConnectError(error, stdioConfig(''))).toMatch(/^Command not found:/);
    expect(describeMcpConnectError(error, stdioConfig('   '))).toMatch(/^Command not found:/);
  });
});

describe('withTimeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the value when the promise resolves before the timeout', async () => {
    vi.useFakeTimers();
    const promise = withTimeout(Promise.resolve(42), 100, 'op');
    const result = await promise;
    expect(result).toBe(42);
  });

  it('rethrows when the promise rejects before the timeout', async () => {
    vi.useFakeTimers();
    const err = new Error('nope');
    await expect(withTimeout(Promise.reject(err), 100, 'op')).rejects.toBe(err);
  });

  it('rejects with a timeout error when the timer fires first', async () => {
    vi.useFakeTimers();
    const never = new Promise<number>(() => undefined);
    const promise = withTimeout(never, 50, 'slow op');
    // Attach the reaction BEFORE advancing — an unhandled rejection during
    // the fake-timer flush would leak as an unhandled error.
    const assertion = expect(promise).rejects.toThrow('slow op timed out after 50ms');
    await vi.advanceTimersByTimeAsync(50);
    await assertion;
  });

  it('clears the timer after settlement (no leaked handle)', async () => {
    vi.useFakeTimers();
    await withTimeout(Promise.resolve('done'), 100, 'op');
    // If the timer were still pending, advancing would reject nothing
    // observable here — but the fake-timer registry must be empty.
    expect((vi.getTimerCount() as unknown as number)).toBe(0);
  });
});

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
