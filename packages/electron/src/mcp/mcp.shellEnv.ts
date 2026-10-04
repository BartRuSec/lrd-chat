import { execFile } from 'node:child_process';
import * as os from 'os';

/**
 * Resolves the user's real PATH for spawning stdio MCP servers.
 *
 * A Dock/Spotlight-launched Electron on macOS has a minimal PATH that lacks
 * user-installed locations (e.g. `~/.local/bin`, homebrew, mise, pnpm), so
 * a bare command like `mcp-wrapper` fails with `ENOENT` even though it works
 * from a terminal. We recover the user's PATH by asking their login shell,
 * then always append a static list of common install dirs, with the
 * process's own PATH segments FIRST so anything that resolves today keeps
 * resolving (a strict superset — no regression).
 *
 * The probe runs at most ONCE per process: the result is cached, and
 * concurrent callers (e.g. the startup auto-connect loop in `main.ts`
 * fanning out parallel `connect()` calls) share the single in-flight
 * probe — startup never spawns N login shells.
 */

let cached: string | null = null;
let inFlight: Promise<string> | null = null;

/** Common user install locations, always appended (posix layout). */
const staticFallbackDirs = (): string[] => {
  const home = os.homedir();
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    `${home}/.local/bin`,
    `${home}/Library/pnpm`,
    `${home}/.local/share/mise/shims`,
    `${home}/.cargo/bin`,
    `${home}/.bun/bin`,
    `${home}/.volta/bin`,
    `${home}/.fnm/aliases/default`,
  ];
};

const uniqueSegments = (segments: string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const segment of segments) {
    if (segment.length > 0 && !seen.has(segment)) {
      seen.add(segment);
      out.push(segment);
    }
  }
  return out;
};

/**
 * The final PATH: process PATH segments first, then the validated login-
 * shell segments (when the probe succeeded), then the static fallback dirs.
 */
const buildPath = (probed: string | null): string => {
  const segments = (process.env.PATH ?? '').split(':').filter((s) => s.length > 0);
  if (probed !== null) {
    segments.push(...probed.split(':'));
  }
  segments.push(...staticFallbackDirs());
  return uniqueSegments(segments).join(':');
};

/**
 * Asks the user's login shell for its PATH. Callback-style so tests can
 * mock `execFile` directly. Resolves `null` on any failure or when the
 * output is not a plausible absolute PATH (every segment must start with
 * `/` and the string must contain `:`).
 */
const probeLoginShellPath = (): Promise<string | null> => {
  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  return new Promise<string | null>((resolve) => {
    execFile(shell, ['-ilc', 'printf "%s" "$PATH"'], { timeout: 3000, env: process.env }, (error, stdout) => {
      if (error) {
        resolve(null);
        return;
      }
      const line = String(stdout ?? '')
        .trim()
        .split('\n')
        .pop()?.trim();
      if (line === undefined || line.length === 0 || !line.includes(':')) {
        resolve(null);
        return;
      }
      const segments = line.split(':');
      if (!segments.every((segment) => segment.startsWith('/'))) {
        resolve(null);
        return;
      }
      resolve(line);
    });
  });
};

/**
 * Returns the augmented PATH (process PATH + login-shell PATH + static
 * fallbacks). Windows skips the login-shell probe entirely (process PATH +
 * static fallbacks only — a known limitation, documented).
 */
export const getAugmentedPath = (): Promise<string> => {
  if (cached !== null) return Promise.resolve(cached);
  if (inFlight) return inFlight;
  if (process.platform === 'win32') {
    cached = buildPath(null);
    return Promise.resolve(cached);
  }
  inFlight = probeLoginShellPath()
    .catch(() => null)
    .then((probed) => buildPath(probed))
    .then((result) => {
      cached = result;
      return result;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
};

/** Test seam — clears the cached PATH and any in-flight probe. */
export const resetShellEnvCacheForTests = (): void => {
  cached = null;
  inFlight = null;
};
