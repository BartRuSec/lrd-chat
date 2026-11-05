import * as os from 'os';
import * as path from 'path';
import type { McpServer } from '../types.js';

/**
 * Spawn environment and `~` expansion for stdio MCP servers. A stdio server
 * is spawned directly (no shell), so nothing expands `~` for it, and its
 * environment is whatever we hand over.
 */

/**
 * Compiles the `mcpEnvBlocklist` setting — comma-separated names, `*` matching
 * any characters, case-insensitive — into anchored regexes. Blank entries are
 * dropped, so an empty setting withholds nothing.
 */
export const compileEnvBlocklist = (blocklist: string): RegExp[] =>
  blocklist
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => new RegExp(`^${entry.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i'));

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
 * the login-shell env) minus keys matching the user's `mcpEnvBlocklist`
 * (credentials by default — a server that needs one sets it in its own
 * `env`), then the server's own `config.env`
 * overlaid — server values **win**, including a custom `PATH`. The SDK types
 * `env` as `Record<string, string>`, so undefined values are dropped.
 */
export const buildStdioEnv = (config: McpServer, blocklist: string): Record<string, string> => {
  const blocked = compileEnvBlocklist(blocklist);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !blocked.some((pattern) => pattern.test(key))) env[key] = value;
  }
  for (const [key, value] of Object.entries(config.env ?? {})) env[key] = expandHomeInEnvValue(value);
  return env;
};
