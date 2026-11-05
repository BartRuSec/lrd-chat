import { describe, it, expect } from 'vitest';
import * as os from 'os';
import { DEFAULT_MCP_ENV_BLOCKLIST } from '@lrd-chat/shared/constants';
import type { McpServer } from '../types.js';
import { buildStdioEnv, compileEnvBlocklist, expandHome } from './mcp.env.js';

describe('expandHome', () => {
  const home = os.homedir();

  it('expands a bare ~ and ~/ paths', () => {
    expect(expandHome('~')).toBe(home);
    expect(expandHome('~/bin/tool')).toBe(`${home}/bin/tool`);
  });

  it('leaves ~user, embedded ~ and plain values alone', () => {
    expect(expandHome('~other/bin')).toBe('~other/bin');
    expect(expandHome('--root=~/x')).toBe('--root=~/x');
    expect(expandHome('/usr/bin')).toBe('/usr/bin');
    expect(expandHome('')).toBe('');
  });
});

describe('compileEnvBlocklist', () => {
  const blocked = (list: string, key: string): boolean => compileEnvBlocklist(list).some((p) => p.test(key));

  it('matches * as any run of characters, case-insensitively, anchored', () => {
    expect(blocked('AWS_*', 'AWS_SECRET_ACCESS_KEY')).toBe(true);
    expect(blocked('AWS_*', 'aws_region')).toBe(true);
    expect(blocked('AWS_*', 'MY_AWS_X')).toBe(false);
    expect(blocked('*TOKEN*', 'GITHUB_TOKEN_2')).toBe(true);
    expect(blocked('*_KEY', 'OPENAI_API_KEY')).toBe(true);
    expect(blocked('*_KEY', 'KEYBOARD')).toBe(false);
  });

  it('treats other regex characters literally and trims entries', () => {
    expect(blocked(' A.B , C+D ', 'A.B')).toBe(true);
    expect(blocked('A.B', 'AXB')).toBe(false);
    expect(blocked('C+D', 'C+D')).toBe(true);
  });

  it('withholds nothing for an empty or blank list', () => {
    expect(compileEnvBlocklist('')).toEqual([]);
    expect(compileEnvBlocklist(' , ,')).toEqual([]);
  });

  it('the default list withholds credentials and passes toolchain variables', () => {
    for (const key of ['GITHUB_TOKEN', 'OPENAI_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'DB_PASSWORD', 'SSH_AUTH_SOCK', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'GOOGLE_APPLICATION_CREDENTIALS', 'ssh_private_key']) {
      expect(blocked(DEFAULT_MCP_ENV_BLOCKLIST, key), key).toBe(true);
    }
    for (const key of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'JAVA_HOME', 'PNPM_HOME', 'CARGO_HOME', 'NVM_DIR', 'XDG_CONFIG_HOME', 'HTTPS_PROXY']) {
      expect(blocked(DEFAULT_MCP_ENV_BLOCKLIST, key), key).toBe(false);
    }
  });
});

describe('buildStdioEnv', () => {
  const server = { id: 's', name: 's', type: 'stdio', enabled: true, env: { FOO: '~/x' }, createdAt: 0, updatedAt: 0 } satisfies McpServer;

  it('drops blocked process keys, keeps the rest, and lets the server env win', () => {
    process.env.LRD_TEST_KEEP = 'k';
    process.env.LRD_TEST_DROP = 'd';
    try {
      const env = buildStdioEnv(server, 'LRD_TEST_DROP');
      expect(env.LRD_TEST_KEEP).toBe('k');
      expect(env.LRD_TEST_DROP).toBeUndefined();
      expect(env.FOO).toBe(`${os.homedir()}/x`);
    } finally {
      delete process.env.LRD_TEST_KEEP;
      delete process.env.LRD_TEST_DROP;
    }
  });

  it('an empty blocklist passes everything', () => {
    process.env.LRD_TEST_TOKEN = 't';
    try {
      expect(buildStdioEnv(server, '').LRD_TEST_TOKEN).toBe('t');
    } finally {
      delete process.env.LRD_TEST_TOKEN;
    }
  });
});
