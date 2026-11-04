import { describe, it, expect } from 'vitest';
import * as os from 'os';
import { expandHome, isWithheldEnvKey } from './mcp.env.js';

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

describe('isWithheldEnvKey', () => {
  it.each(['GITHUB_TOKEN', 'OPENAI_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'DB_PASSWORD', 'SSH_AUTH_SOCK', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'GOOGLE_APPLICATION_CREDENTIALS', 'ssh_private_key'])(
    'withholds %s',
    (key) => {
      expect(isWithheldEnvKey(key)).toBe(true);
    },
  );

  it.each(['PATH', 'HOME', 'LANG', 'LC_ALL', 'JAVA_HOME', 'PNPM_HOME', 'CARGO_HOME', 'NVM_DIR', 'XDG_CONFIG_HOME', 'HTTPS_PROXY'])(
    'passes %s',
    (key) => {
      expect(isWithheldEnvKey(key)).toBe(false);
    },
  );
});
