import { describe, it, expect } from 'vitest';
import { validateMcpServerInput, type NewMcpServerInputLike } from './mcpValidation.js';

const stdioBase: NewMcpServerInputLike = {
  name: 'My Server',
  type: 'stdio',
  command: 'node /path/to/server.js --flag value',
};

const httpBase: NewMcpServerInputLike = {
  name: 'My Server',
  type: 'http',
  url: 'http://localhost:9000/mcp',
};

describe('validateMcpServerInput', () => {
  it('valid stdio input → valid with no errors', () => {
    expect(validateMcpServerInput(stdioBase)).toEqual({ valid: true, errors: {} });
  });

  it('valid http input → valid with no errors', () => {
    expect(validateMcpServerInput(httpBase)).toEqual({ valid: true, errors: {} });
  });

  it('empty name (whitespace) → name error', () => {
    const r = validateMcpServerInput({ ...stdioBase, name: '   ' });
    expect(r.valid).toBe(false);
    expect(r.errors.name).toBe('Name is required');
  });

  it('name longer than 64 chars (after trim) → name error', () => {
    const r = validateMcpServerInput({ ...stdioBase, name: 'a'.repeat(65) });
    expect(r.valid).toBe(false);
    expect(r.errors.name).toBe('Name must be 64 characters or fewer');
  });

  it('trims name before the length check — 64 chars with padding is valid', () => {
    const name = ' '.repeat(5) + 'a'.repeat(64) + ' '.repeat(5);
    expect(validateMcpServerInput({ ...stdioBase, name }).valid).toBe(true);
  });

  it('stdio without command → command error', () => {
    const r = validateMcpServerInput({ ...stdioBase, command: undefined });
    expect(r.valid).toBe(false);
    expect(r.errors.command).toBe('Command is required');
  });

  it('stdio with whitespace-only command → command error', () => {
    const r = validateMcpServerInput({ ...stdioBase, command: '   ' });
    expect(r.valid).toBe(false);
    expect(r.errors.command).toBe('Command is required');
  });

  it('http without url → url error', () => {
    const r = validateMcpServerInput({ ...httpBase, url: undefined });
    expect(r.valid).toBe(false);
    expect(r.errors.url).toBe('URL is required');
  });

  it('http with malformed url → url error', () => {
    const r = validateMcpServerInput({ ...httpBase, url: 'not a url' });
    expect(r.valid).toBe(false);
    expect(r.errors.url).toBe('URL is not a valid URL');
  });

  it('http with non-http(s) protocol → url error', () => {
    const r = validateMcpServerInput({ ...httpBase, url: 'ftp://example.com/mcp' });
    expect(r.valid).toBe(false);
    expect(r.errors.url).toBe('URL is not a valid URL');
  });

  it('maxToolCalls: 0 → valid (unlimited is a legal value)', () => {
    expect(validateMcpServerInput({ ...stdioBase, maxToolCalls: 0 })).toEqual({ valid: true, errors: {} });
  });

  it('maxToolCalls: 10000 → valid (no upper bound)', () => {
    expect(validateMcpServerInput({ ...stdioBase, maxToolCalls: 10000 })).toEqual({ valid: true, errors: {} });
  });

  it('maxToolCalls: -1 → maxToolCalls error', () => {
    const r = validateMcpServerInput({ ...stdioBase, maxToolCalls: -1 });
    expect(r.valid).toBe(false);
    expect(r.errors.maxToolCalls).toBe('Tool call limit must be 0 (unlimited) or a positive integer');
  });

  it('maxToolCalls: 1.5 → maxToolCalls error', () => {
    const r = validateMcpServerInput({ ...stdioBase, maxToolCalls: 1.5 });
    expect(r.valid).toBe(false);
    expect(r.errors.maxToolCalls).toBe('Tool call limit must be 0 (unlimited) or a positive integer');
  });

  it('maxToolCalls: undefined → valid (the field is optional)', () => {
    expect(validateMcpServerInput({ ...stdioBase, maxToolCalls: undefined })).toEqual({ valid: true, errors: {} });
  });

  it('timeout: a positive integer → valid', () => {
    expect(validateMcpServerInput({ ...stdioBase, timeout: 5000 })).toEqual({ valid: true, errors: {} });
  });

  it('timeout: 0 → timeout error (0 has no meaning for a duration)', () => {
    const r = validateMcpServerInput({ ...stdioBase, timeout: 0 });
    expect(r.valid).toBe(false);
    expect(r.errors.timeout).toBe('Timeout must be a positive integer (milliseconds)');
  });

  it('timeout: -5 → timeout error', () => {
    const r = validateMcpServerInput({ ...stdioBase, timeout: -5 });
    expect(r.valid).toBe(false);
    expect(r.errors.timeout).toBe('Timeout must be a positive integer (milliseconds)');
  });

  it('timeout: 1.5 → timeout error', () => {
    const r = validateMcpServerInput({ ...stdioBase, timeout: 1.5 });
    expect(r.valid).toBe(false);
    expect(r.errors.timeout).toBe('Timeout must be a positive integer (milliseconds)');
  });

  it('timeout: undefined → valid (the field is optional)', () => {
    expect(validateMcpServerInput({ ...stdioBase, timeout: undefined })).toEqual({ valid: true, errors: {} });
  });

  describe('TLS trust (http only)', () => {
    const httpBase = { name: 'S', type: 'http' as const, url: 'https://127.0.0.1:27124' };

    it('accepts system and pinned', () => {
      expect(validateMcpServerInput({ ...httpBase, tlsTrust: 'system' }).valid).toBe(true);
      expect(validateMcpServerInput({ ...httpBase, tlsTrust: 'pinned', pinnedKeySha256: 'a'.repeat(64) }).valid).toBe(true);
    });

    it('rejects an unknown trust mode and a malformed pin', () => {
      expect(validateMcpServerInput({ ...httpBase, tlsTrust: 'off' }).errors.tlsTrust).toBeDefined();
      expect(validateMcpServerInput({ ...httpBase, pinnedKeySha256: 'xyz' }).errors.pinnedKeySha256).toBeDefined();
    });
  });
});

describe('disabledTools', () => {
  const base = { name: 'S', type: 'stdio' as const, command: 'node s.js' };

  it('accepts a string list and rejects anything else', () => {
    expect(validateMcpServerInput({ ...base, disabledTools: ['a'] }).valid).toBe(true);
    expect(validateMcpServerInput({ ...base, disabledTools: [1 as unknown as string] }).errors.disabledTools).toBeDefined();
  });
});

describe('validateMcpServerInput — apiKeyExpression', () => {
  const http = { name: 'Web', type: 'http' as const, url: 'https://x.example/mcp' };

  it('accepts ${env:…} and ${file:…}; empty/undefined is fine', () => {
    expect(validateMcpServerInput({ ...http, apiKeyExpression: '${env:KEY}' }).valid).toBe(true);
    expect(validateMcpServerInput({ ...http, apiKeyExpression: '${file:~/k}' }).valid).toBe(true);
    expect(validateMcpServerInput({ ...http, apiKeyExpression: '' }).valid).toBe(true);
    expect(validateMcpServerInput(http).valid).toBe(true);
  });

  it('rejects anything that is not exactly one expression', () => {
    const r = validateMcpServerInput({ ...http, apiKeyExpression: 'sk-literal' });
    expect(r.valid).toBe(false);
    expect(r.errors.apiKeyExpression).toMatch(/\$\{env:NAME\}/);
  });
});
