import * as path from 'path';
import { shellEnv } from 'shell-env';
import { createLogger } from '../logging/logging.js';

const log = createLogger('shellenv');

/** How long startup waits for the login shell before carrying on with the process env. */
const SHELL_ENV_TIMEOUT_MS = 5000;

/** `shell-env` splits `env` output on newlines, so a multi-line value leaves stray non-identifier "keys" behind. */
const VALID_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

const uniqueSegments = (segments: string[]): string[] => [...new Set(segments.filter((s) => s.length > 0))];

/**
 * Copies the login shell's environment into `target`: a key already present
 * is left alone (launchd/Electron values win), except `PATH`, which becomes
 * the shell's segments followed by any the process had that the shell does
 * not — nothing that resolves today stops resolving.
 */
export const mergeShellEnv = (target: NodeJS.ProcessEnv, shell: Readonly<Record<string, string>>): void => {
  for (const [key, value] of Object.entries(shell)) {
    if (key === 'PATH' || !VALID_KEY.test(key)) continue;
    if (target[key] === undefined) target[key] = value;
  }
  if (shell.PATH) {
    target.PATH = uniqueSegments([
      ...shell.PATH.split(path.delimiter),
      ...(target.PATH ?? '').split(path.delimiter),
    ]).join(path.delimiter);
  }
};

/**
 * Entry point — loads the user's login-shell environment (PATH, JAVA_HOME,
 * PNPM_HOME, CARGO_HOME, …) into `process.env`. A Dock/Finder/menu-launched
 * Electron inherits a minimal environment, so spawned processes (stdio MCP
 * servers) could not find tools the user's terminal can. Windows GUI apps
 * already inherit the full environment, so `shell-env` is a no-op there.
 *
 * Never rejects: a hung or failing shell (bounded by a timeout) is logged and
 * startup carries on with the environment it has.
 */
export const loadLoginShellEnv = async (): Promise<void> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`login shell did not respond within ${SHELL_ENV_TIMEOUT_MS}ms`)), SHELL_ENV_TIMEOUT_MS);
    });
    mergeShellEnv(process.env, await Promise.race([shellEnv(), timeout]));
  } catch (error) {
    log.warn('Failed to load the login-shell environment:', error);
  } finally {
    clearTimeout(timer);
  }
};
