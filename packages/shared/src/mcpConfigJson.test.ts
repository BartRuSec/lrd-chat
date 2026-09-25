import { describe, it, expect } from 'vitest';
import {
  parseMcpServerConfigJson,
  serializeMcpServerConfig,
  serializeSingleServerJson,
  serializeAllServersJson,
  type ParsedMcpServerConfig,
} from './mcpConfigJson.js';

const ok = (raw: string): ParsedMcpServerConfig => {
  const result = parseMcpServerConfigJson(raw);
  if (!result.ok) throw new Error(`Expected ok, got error: ${result.error}`);
  return result.value;
};

const fails = (raw: string): string => {
  const result = parseMcpServerConfigJson(raw);
  if (result.ok) throw new Error('Expected a parse error, got ok');
  return result.error;
};

describe('parseMcpServerConfigJson', () => {
  it('parses a bare stdio body', () => {
    const value = ok('{ "command": "node", "args": ["server.js"] }');
    expect(value).toEqual({ type: 'stdio', command: 'node', args: ['server.js'] });
  });

  it('parses a bare http body with headers, inferring type from url', () => {
    const value = ok('{ "url": "https://mcp.example.com", "headers": { "X-Key": "abc" } }');
    expect(value).toEqual({ type: 'http', url: 'https://mcp.example.com', headers: { 'X-Key': 'abc' } });
  });

  it('maps "type": "sse" to http', () => {
    const value = ok('{ "type": "sse", "url": "https://mcp.example.com/sse" }');
    expect(value.type).toBe('http');
  });

  it("parses the user's own unwrapped single-name-key shape", () => {
    const value = ok('{ "gmail": { "command": "npx", "args": ["-y", "@klodr/gmail-mcp"] } }');
    expect(value).toEqual({ name: 'gmail', type: 'stdio', command: 'npx', args: ['-y', '@klodr/gmail-mcp'] });
  });

  it('unwraps a single-key mcpServers wrapper, setting name from the key', () => {
    const value = ok('{ "mcpServers": { "gmail": { "command": "npx" } } }');
    expect(value.name).toBe('gmail');
    expect(value.type).toBe('stdio');
    expect(value.command).toBe('npx');
  });

  it('errors on a multi-key mcpServers wrapper, naming the keys', () => {
    const error = fails('{ "mcpServers": { "a": { "command": "x" }, "b": { "command": "y" } } }');
    expect(error).toContain("found 2");
    expect(error).toContain("'a'");
    expect(error).toContain("'b'");
  });

  it('errors on an empty mcpServers wrapper', () => {
    expect(fails('{ "mcpServers": {} }')).toMatch(/No servers found/);
  });

  it('errors on array input, pointing at Export all', () => {
    expect(fails('[{ "command": "x" }]')).toMatch(/Export all/);
  });

  it('errors on malformed JSON, wrapping the native message', () => {
    expect(fails('{ not json')).toMatch(/^Invalid JSON: /);
  });

  it('errors when neither command nor url is present', () => {
    expect(fails('{ "name": "x" }')).toMatch(/must include either/);
  });

  it('errors when both command and url are present with no explicit type', () => {
    expect(fails('{ "command": "node", "url": "https://x" }')).toMatch(/disambiguate/);
  });

  it('an explicit type resolves the command+url ambiguity', () => {
    const value = ok('{ "command": "node", "url": "https://x", "type": "stdio" }');
    expect(value.type).toBe('stdio');
  });

  it('errors on an unknown type value', () => {
    expect(fails('{ "type": "weird", "command": "x" }')).toMatch(/Unknown "type"/);
  });

  it('errors on wrong-typed fields', () => {
    expect(fails('{ "command": "x", "args": "not-an-array" }')).toMatch(/"args" must be/);
    expect(fails('{ "command": "x", "env": { "A": 1 } }')).toMatch(/"env" must be/);
    expect(fails('{ "url": "https://x", "headers": "nope" }')).toMatch(/"headers" must be/);
    expect(fails('{ "command": "x", "apiKey": 5 }')).toMatch(/"apiKey" must be/);
    expect(fails('{ "command": "x", "allowAttachments": "yes" }')).toMatch(/"allowAttachments" must be/);
    expect(fails('{ "command": "x", "maxToolCalls": -1 }')).toMatch(/"maxToolCalls" must be/);
    expect(fails('{ "command": "x", "maxToolCalls": 1.5 }')).toMatch(/"maxToolCalls" must be/);
  });

  it('errors on a non-positive timeout (0 is not meaningful for a duration)', () => {
    expect(fails('{ "command": "x", "timeout": 0 }')).toMatch(/"timeout" must be/);
    expect(fails('{ "command": "x", "timeout": -5 }')).toMatch(/"timeout" must be/);
  });

  it('accepts a positive integer timeout', () => {
    expect(ok('{ "command": "x", "timeout": 5000 }').timeout).toBe(5000);
  });

  it('strips any "enabled" key from the source JSON', () => {
    const value = ok('{ "command": "x", "enabled": false }') as ParsedMcpServerConfig & { enabled?: boolean };
    expect(value.enabled).toBeUndefined();
    expect(Object.keys(value)).not.toContain('enabled');
  });

  it('ignores unknown extra keys (forward-compatible with real external configs)', () => {
    const value = ok('{ "command": "x", "someFutureField": true }');
    expect(value).toEqual({ type: 'stdio', command: 'x' });
  });
});

describe('serializeMcpServerConfig / serializeSingleServerJson', () => {
  it('serializes a stdio config with type/command/args/env', () => {
    const server: ParsedMcpServerConfig = {
      type: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: { FOO: 'bar' },
    };
    expect(serializeMcpServerConfig(server)).toEqual({
      type: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: { FOO: 'bar' },
    });
  });

  it('serializes an http config with url/headers/apiKey', () => {
    const server: ParsedMcpServerConfig = {
      type: 'http',
      url: 'https://x',
      headers: { 'X-Key': 'a' },
      apiKey: 'sk-1',
    };
    expect(serializeMcpServerConfig(server)).toEqual({
      type: 'http',
      url: 'https://x',
      headers: { 'X-Key': 'a' },
      apiKey: 'sk-1',
    });
  });

  it('never includes name or enabled', () => {
    const server = { name: 'gmail', type: 'stdio', command: 'npx' } as ParsedMcpServerConfig;
    const out = serializeMcpServerConfig(server);
    expect(out.name).toBeUndefined();
    expect(out.enabled).toBeUndefined();
  });

  it('omits maxToolCalls when it equals the default', () => {
    const server: ParsedMcpServerConfig = { type: 'stdio', command: 'x', maxToolCalls: 8 };
    expect(serializeMcpServerConfig(server).maxToolCalls).toBeUndefined();
  });

  it('includes a non-default maxToolCalls', () => {
    const server: ParsedMcpServerConfig = { type: 'stdio', command: 'x', maxToolCalls: 3 };
    expect(serializeMcpServerConfig(server).maxToolCalls).toBe(3);
  });

  it('includes timeout when set', () => {
    const server: ParsedMcpServerConfig = { type: 'stdio', command: 'x', timeout: 5000 };
    expect(serializeMcpServerConfig(server).timeout).toBe(5000);
  });

  it('round-trips a stdio config through parse', () => {
    const server: ParsedMcpServerConfig = { type: 'stdio', command: 'node', args: ['a', 'b'], env: { A: '1' } };
    const parsed = ok(serializeSingleServerJson(server));
    expect(parsed).toEqual(server);
  });

  it('round-trips an http config through parse', () => {
    const server: ParsedMcpServerConfig = {
      type: 'http',
      url: 'https://x',
      headers: { A: 'b' },
      apiKey: 'sk',
      timeout: 3000,
    };
    const parsed = ok(serializeSingleServerJson(server));
    expect(parsed).toEqual(server);
  });
});

describe('serializeAllServersJson', () => {
  it('produces a mcpServers-keyed document', () => {
    const json = serializeAllServersJson([
      { name: 'gmail', type: 'stdio', command: 'npx', args: ['-y', '@klodr/gmail-mcp'] },
      { name: 'web', type: 'http', url: 'https://x' },
    ]);
    expect(JSON.parse(json)).toEqual({
      mcpServers: {
        gmail: { type: 'stdio', command: 'npx', args: ['-y', '@klodr/gmail-mcp'] },
        web: { type: 'http', url: 'https://x' },
      },
    });
  });

  it('de-dupes colliding names deterministically in list order', () => {
    const json = serializeAllServersJson([
      { name: 'dup', type: 'stdio', command: 'a' },
      { name: 'dup', type: 'stdio', command: 'b' },
      { name: 'dup', type: 'stdio', command: 'c' },
    ]);
    const parsed = JSON.parse(json) as { mcpServers: Record<string, { command: string }> };
    expect(Object.keys(parsed.mcpServers)).toEqual(['dup', 'dup (2)', 'dup (3)']);
    expect(parsed.mcpServers['dup'].command).toBe('a');
    expect(parsed.mcpServers['dup (2)'].command).toBe('b');
    expect(parsed.mcpServers['dup (3)'].command).toBe('c');
  });

  it('each entry can be re-imported into the single-server parser', () => {
    const json = serializeAllServersJson([{ name: 'gmail', type: 'stdio', command: 'npx', args: ['-y'] }]);
    const value = ok(json);
    expect(value).toEqual({ name: 'gmail', type: 'stdio', command: 'npx', args: ['-y'] });
  });
});
