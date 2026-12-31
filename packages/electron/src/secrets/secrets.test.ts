import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveApiKey, checkExpression } from './secrets.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-secrets-'));
  delete process.env.LRD_TEST_KEY;
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  delete process.env.LRD_TEST_KEY;
});

describe('resolveApiKey', () => {
  it('returns the literal apiKey without parsing it — even when it looks like an expression', async () => {
    process.env.LRD_TEST_KEY = 'from-env';
    expect(await resolveApiKey({ apiKey: '${env:LRD_TEST_KEY}' })).toBe('${env:LRD_TEST_KEY}');
    expect(await resolveApiKey({ apiKey: 'sk-1', apiKeyExpression: '' })).toBe('sk-1');
  });

  it('returns undefined when nothing is configured', async () => {
    expect(await resolveApiKey({})).toBeUndefined();
    expect(await resolveApiKey({ apiKey: '' })).toBeUndefined();
  });

  it('the expression wins over the literal key', async () => {
    process.env.LRD_TEST_KEY = 'from-env';
    expect(await resolveApiKey({ apiKey: 'literal', apiKeyExpression: '${env:LRD_TEST_KEY}' })).toBe('from-env');
  });

  it('env: set → value; unset → error naming the variable only', async () => {
    await expect(resolveApiKey({ apiKeyExpression: '${env:LRD_TEST_KEY}' })).rejects.toThrow(
      'Failed to resolve API key expression: environment variable LRD_TEST_KEY is not set',
    );
  });

  it('file: trims contents; reads again on every call (rotation)', async () => {
    const file = path.join(dir, 'key');
    fs.writeFileSync(file, '  sk-one\n');
    const source = { apiKeyExpression: `\${file:${file}}` };
    expect(await resolveApiKey(source)).toBe('sk-one');
    fs.writeFileSync(file, 'sk-two\n');
    expect(await resolveApiKey(source)).toBe('sk-two');
  });

  it('file: ~ expands to the home directory', async () => {
    const rel = `.lrd-secrets-test-${process.pid}`;
    const file = path.join(os.homedir(), rel);
    fs.writeFileSync(file, 'sk-home');
    try {
      expect(await resolveApiKey({ apiKeyExpression: `\${file:~/${rel}}` })).toBe('sk-home');
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it('file: missing or empty → error, never the contents', async () => {
    const missing = path.join(dir, 'nope');
    await expect(resolveApiKey({ apiKeyExpression: `\${file:${missing}}` })).rejects.toThrow(/file not found/);
    const empty = path.join(dir, 'empty');
    fs.writeFileSync(empty, ' \n');
    await expect(resolveApiKey({ apiKeyExpression: `\${file:${empty}}` })).rejects.toThrow(/file is empty/);
  });

  it('a malformed expression is an error — no fallback to the literal', async () => {
    await expect(resolveApiKey({ apiKey: 'literal', apiKeyExpression: 'sk-oops' })).rejects.toThrow(/invalid expression/);
  });
});

describe('checkExpression', () => {
  it('ok when it resolves; reason (not the value) when it does not', async () => {
    process.env.LRD_TEST_KEY = 'super-secret';
    expect(await checkExpression('${env:LRD_TEST_KEY}')).toEqual({ ok: true });
    delete process.env.LRD_TEST_KEY;
    const bad = await checkExpression('${env:LRD_TEST_KEY}');
    expect(bad).toEqual({ ok: false, reason: 'environment variable LRD_TEST_KEY is not set' });
    expect(JSON.stringify(await checkExpression('nonsense'))).toContain('invalid expression');
  });
});
