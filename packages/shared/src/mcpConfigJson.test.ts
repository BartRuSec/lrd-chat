import { describe, it, expect } from 'vitest';
import {
  parseMcpServerConfigJson,
  serializeMcpServerConfig,
  serializeSingleServerJson,
  serializeAllServersJson,
  parseAllServersJson,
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

const okAll = (raw: string): ParsedMcpServerConfig[] => {
  const result = parseAllServersJson(raw);
  if (!result.ok) throw new Error(`Expected ok, got error: ${result.error}`);
  return result.servers;
};

const failsAll = (raw: string): string => {
  const result = parseAllServersJson(raw);
  if (result.ok) throw new Error('Expected a parse error, got ok');
  return result.error;
};

describe('parseAllServersJson', () => {
  it('round-trips serializeAllServersJson (the export format)', () => {
    const doc = serializeAllServersJson([
      { name: 'Echo', type: 'stdio', command: 'node x.js', args: ['--flag'], env: { FOO: 'bar' } },
      { name: 'Web', type: 'http', url: 'https://x', headers: { 'X-A': '1' }, apiKey: 'sk-1', maxToolCalls: 3 },
    ]);
    const servers = okAll(doc);
    expect(servers).toHaveLength(2);
    expect(servers[0]).toEqual({
      name: 'Echo',
      type: 'stdio',
      command: 'node x.js',
      args: ['--flag'],
      env: { FOO: 'bar' },
    });
    expect(servers[1]).toEqual({
      name: 'Web',
      type: 'http',
      url: 'https://x',
      headers: { 'X-A': '1' },
      apiKey: 'sk-1',
      maxToolCalls: 3,
    });
  });

  it('imports a claude_desktop_config.json-shaped document', () => {
    const doc = JSON.stringify({
      mcpServers: {
        fs: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'] },
        remote: { type: 'sse', url: 'https://mcp.example.com/sse' },
      },
    });
    const servers = okAll(doc);
    expect(servers[0]).toMatchObject({ name: 'fs', type: 'stdio', command: 'npx' });
    expect(servers[1]).toMatchObject({ name: 'remote', type: 'http', url: 'https://mcp.example.com/sse' });
  });

  it('accepts a single wrapped mcpServers entry', () => {
    const servers = okAll('{ "mcpServers": { "solo": { "command": "node s.js" } } }');
    expect(servers).toEqual([{ name: 'solo', type: 'stdio', command: 'node s.js' }]);
  });

  it('delegates a single bare body to the single-server parser', () => {
    const servers = okAll('{ "command": "node s.js", "args": ["a"] }');
    expect(servers).toEqual([{ type: 'stdio', command: 'node s.js', args: ['a'] }]);
  });

  it('delegates a bare name-keyed shorthand to the single-server parser', () => {
    const servers = okAll('{ "gmail": { "command": "npx", "args": ["-y", "gmail-mcp"] } }');
    expect(servers).toEqual([{ name: 'gmail', type: 'stdio', command: 'npx', args: ['-y', 'gmail-mcp'] }]);
  });

  it("never reads an 'enabled' key — imported config cannot toggle connection state", () => {
    const doc = '{ "mcpServers": { "a": { "command": "node a.js", "enabled": false } } }';
    const servers = okAll(doc);
    expect(servers[0]).not.toHaveProperty('enabled');
  });

  it('rejects an empty mcpServers object', () => {
    expect(failsAll('{ "mcpServers": {} }')).toContain("No servers found under 'mcpServers'");
  });

  it('rejects a JSON list', () => {
    expect(failsAll('[{ "command": "node a.js" }]')).toContain('not a JSON list');
  });

  it('rejects corrupt JSON', () => {
    expect(failsAll('{ not json')).toContain('Invalid JSON');
  });

  it('rejects a non-object mcpServers value with a clear message', () => {
    expect(failsAll('{ "mcpServers": ["x"] }')).toContain("'mcpServers' must be an object");
  });

  it('rejects a non-object entry body, naming the entry', () => {
    expect(failsAll('{ "mcpServers": { "a": "nope" } }')).toContain("'mcpServers.a' must be an object");
  });

  it('rejects an entry with no command/url/type, prefixed with the entry key', () => {
    const message = failsAll('{ "mcpServers": { "a": { "command": "node a.js" }, "broken": { "foo": 1 } } }');
    expect(message).toContain("'mcpServers.broken'");
  });

  it('rejects a non-object entry even when other entries are valid', () => {
    const message = failsAll('{ "mcpServers": { "a": { "command": "node a.js" }, "bad": null } }');
    expect(message).toContain("'mcpServers.bad' must be an object");
  });
});

describe('tlsTrust / pinnedKeySha256', () => {
  const pin = 'a'.repeat(64);
  const parse = (body: object) => parseMcpServerConfigJson(JSON.stringify(body));

  it('round-trips pinned trust with its pin', () => {
    const parsed = parse({ type: 'http', url: 'https://x', tlsTrust: 'pinned', pinnedKeySha256: pin });
    expect(parsed).toEqual({ ok: true, value: { type: 'http', url: 'https://x', tlsTrust: 'pinned', pinnedKeySha256: pin } });
    if (!parsed.ok) throw new Error('unreachable');
    expect(serializeMcpServerConfig(parsed.value)).toEqual({ type: 'http', url: 'https://x', tlsTrust: 'pinned', pinnedKeySha256: pin });
  });

  it('drops a pin that is not in pinned mode', () => {
    const parsed = parse({ type: 'http', url: 'https://x', pinnedKeySha256: pin });
    expect(parsed).toEqual({ ok: true, value: { type: 'http', url: 'https://x' } });
    expect(serializeMcpServerConfig({ type: 'http', url: 'https://x', tlsTrust: 'system', pinnedKeySha256: pin })).toEqual({
      type: 'http',
      url: 'https://x',
    });
  });

  it('rejects an invalid mode or malformed pin', () => {
    expect(parse({ type: 'http', url: 'https://x', tlsTrust: 'nope' }).ok).toBe(false);
    expect(parse({ type: 'http', url: 'https://x', tlsTrust: 'pinned', pinnedKeySha256: 'zz' }).ok).toBe(false);
  });
});

describe('disabledTools', () => {
  const parse = (body: object) => parseMcpServerConfigJson(JSON.stringify(body));

  it('round-trips a non-empty list and omits an empty one', () => {
    const parsed = parse({ type: 'stdio', command: 'node a.js', disabledTools: ['x'] });
    expect(parsed).toEqual({ ok: true, value: { type: 'stdio', command: 'node a.js', disabledTools: ['x'] } });
    if (!parsed.ok) throw new Error('unreachable');
    expect(serializeMcpServerConfig(parsed.value)).toMatchObject({ disabledTools: ['x'] });
    expect(serializeMcpServerConfig({ type: 'stdio', command: 'node a.js', disabledTools: [] })).not.toHaveProperty('disabledTools');
  });

  it('rejects a non-string-array value', () => {
    expect(parse({ type: 'stdio', command: 'node a.js', disabledTools: [1] }).ok).toBe(false);
  });
});

describe('apiKeyExpression', () => {
  it('round-trips as a separate field next to apiKey', () => {
    const cfg: ParsedMcpServerConfig = { type: 'http', url: 'https://x', apiKey: 'sk-1', apiKeyExpression: '${env:KEY}' };
    expect(serializeMcpServerConfig(cfg)).toMatchObject({ apiKey: 'sk-1', apiKeyExpression: '${env:KEY}' });
    expect(ok(serializeSingleServerJson(cfg))).toMatchObject({ apiKey: 'sk-1', apiKeyExpression: '${env:KEY}' });
  });

  it('never infers an expression from a literal apiKey', () => {
    const parsed = ok('{ "url": "https://x", "apiKey": "${env:KEY}" }');
    expect(parsed.apiKey).toBe('${env:KEY}');
    expect(parsed.apiKeyExpression).toBeUndefined();
  });

  it('rejects a malformed apiKeyExpression and a non-string one', () => {
    expect(parseMcpServerConfigJson('{ "url": "https://x", "apiKeyExpression": "literal" }').ok).toBe(false);
    expect(parseMcpServerConfigJson('{ "url": "https://x", "apiKeyExpression": 5 }').ok).toBe(false);
  });

  it('is exported in the all-servers document', () => {
    const doc = serializeAllServersJson([{ name: 'A', type: 'http', url: 'https://x', apiKeyExpression: '${file:/k}' }]);
    expect(JSON.parse(doc).mcpServers.A.apiKeyExpression).toBe('${file:/k}');
  });
});
