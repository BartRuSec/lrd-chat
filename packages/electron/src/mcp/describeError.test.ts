import { describe, it, expect } from 'vitest';
import type { McpServer } from '../types.js';
import { describeMcpConnectError } from './describeError.js';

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
