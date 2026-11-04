import * as os from 'os';
import * as path from 'path';
import type { McpServer } from '../types.js';

/**
 * Spawn environment and `~` expansion for stdio MCP servers. A stdio server
 * is spawned directly (no shell), so nothing expands `~` for it, and its
 * environment is whatever we hand over.
 */

/**
 * Process env keys withheld from stdio servers: credentials and the Electron
 * runtime's own switches. The login-shell environment (loaded into
 * `process.env` at startup by `shellenv/`) is otherwise passed through, so
 * toolchain variables (JAVA_HOME, PNPM_HOME, CARGO_HOME, …) reach the server
 * as they do from a terminal. A server that needs a withheld key sets it in
 * its own `env`.
 */
const SECRET_KEY_PATTERN = /TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|PRIVATE_KEY|API_?KEY|ACCESS_KEY|_KEY$/i;
const WITHHELD_PREFIX_PATTERN = /^(AWS_|AZURE_|GH_|GITHUB_|GITLAB_|ELECTRON_)/i;
const WITHHELD_KEYS = new Set(['NODE_OPTIONS', 'SSH_AUTH_SOCK']);

export const isWithheldEnvKey = (key: string): boolean =>
  WITHHELD_KEYS.has(key) || WITHHELD_PREFIX_PATTERN.test(key) || SECRET_KEY_PATTERN.test(key);

/** `~` or `~/…` (`~\…` too) → the home directory; `~user` and anything else is left as is. */
export const expandHome = (token: string): string => {
  if (token === '~') return os.homedir();
  if (token.startsWith('~/') || token.startsWith('~\\')) return path.join(os.homedir(), token.slice(2));
  return token;
};

/** `expandHome` on every `PATH`-style segment of an env value (`~/bin:$HOME/x` → `/Users/me/bin:…`). */
const expandHomeInEnvValue = (value: string): string =>
  value.split(path.delimiter).map(expandHome).join(path.delimiter);

/**
 * The spawn environment for a stdio transport: the process env (which holds
 * the login-shell env) minus withheld keys, then the server's own `config.env`
 * overlaid — server values **win**, including a custom `PATH`. The SDK types
 * `env` as `Record<string, string>`, so undefined values are dropped.
 */
export const buildStdioEnv = (config: McpServer): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !isWithheldEnvKey(key)) env[key] = value;
  }
  for (const [key, value] of Object.entries(config.env ?? {})) env[key] = expandHomeInEnvValue(value);
  return env;
};
