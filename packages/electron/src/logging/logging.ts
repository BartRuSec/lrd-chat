import { defineEvents } from '@lrd-chat/shared/ipc';
import { app } from 'electron';
import * as fs from 'fs';
import winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import type { RendererLogEntry } from '../types.js';

/**
 * Main-process logging (F3.6) — one winston logger per module scope.
 *
 * Every main-process module gets its logger with `createLogger('<module>')`
 * at module scope (e.g. `const log = createLogger('mcp')`) — the logger
 * replaces `console.*` in the main modules; the GUI's `console.*` is a
 * separate concern (F3.6 routes renderer errors here over IPC instead).
 *
 * Output:
 * - **File** — JSON lines under `app.getPath('logs')`, one file per day
 *   (`lrd-chat-YYYY-MM-DD.log`), rotated at ~10 MB (`maxSize: '10m'`),
 *   ~14 days kept (`maxFiles: '14d'`), older files zipped (`zippedArchive`).
 *   Every line carries `level`, `message`, `scope`, `timestamp` plus any
 *   (redacted) meta.
 * - **Console** — ONLY when `NODE_ENV === 'development'`: a readable,
 *   colorized one-liner. Packaged builds never get a console transport.
 *   (`scripts/dev.mjs` sets `NODE_ENV=development` for the Electron
 *   process so the standard `pnpm dev` flow gets it.)
 *
 * Levels: `error` / `warn` / `info` always; `debug` only when
 * `NODE_ENV === 'development'` OR the app's `debug` setting is on. This
 * module does NOT import `settings/` (that would cycle — `settings.ts`
 * creates its own logger at module scope, as does every other module):
 * instead `settings/` hands a synchronous read of the (future) `debug`
 * setting back here via `registerDebugSettingGetter`. Until that getter is
 * registered (fresh import / unit tests) or it reports `false`, the
 * setting is treated as OFF — and `AppSettings` has no `debug` field yet
 * anyway, so it is off until that setting ships. The level is pinned per
 * logger instance (resolved at creation), so toggling the setting takes
 * effect from the next app start.
 *
 * Redaction — `redact()` (exported so later F3.6 sub-phases reuse it):
 * - API keys / Authorization headers / tokens / passwords / secrets: any
 *   meta key matching `SENSITIVE_KEY` has its value replaced with
 *   `[REDACTED]`, and every string (including the log message itself —
 *   call sites template error text into it) is scrubbed for `Bearer …` and
 *   `sk-…` key shapes.
 * - Chat-message bodies and file contents: NEVER logged. Call sites must
 *   not pass a body to the logger, and `redact()` is the mechanical
 *   backstop — meta keys named `content` / `body` / … are replaced with
 *   `[CONTENT-OMITTED]`.
 *
 * Test/dev fallback: if `app.getPath('logs')` is unusable (early startup
 * before the path resolves, or a unit test with a bare `electron` mock),
 * the file transport is dropped and the logger is console-only (dev) or a
 * no-op — logging must never crash the module that imports it.
 *
 * Created loggers are kept in a module-level set so `flushLoggers()` (the
 * quit / fatal-exit drain, F3.6b) can close every file transport at once —
 * winston has no global flush, and each scope owns its own transports.
 */

/** The four log levels, most severe first. */
export const LOG_LEVELS = { error: 0, warn: 1, info: 2, debug: 3 } as const;

/** Value stamped over any credential (API key, Authorization, token, …). */
export const REDACTED = '[REDACTED]';

/** Value stamped over a chat-message body / file content that slipped through. */
const CONTENT_OMITTED = '[CONTENT-OMITTED]';

/** Meta key names whose VALUE is a credential — replaced, never logged. */
const SENSITIVE_KEY =
  /(api[-_]?keys?|authorization|bearer|tokens?|secrets?|passwords?|credentials?|passphrase|auth)/i;

/** Meta key names that hold a message/file body — the body is never logged. */
const CONTENT_KEY = /^(?:file[-_]?|raw[-_]?|chat[-_]?|message[-_])?(?:contents?|body|bodies)$/i;

/** `Bearer <token>` — an Authorization header value or a key embedded in error text. */
const BEARER_PATTERN = /\bbearer\s+[a-z0-9._~+/=-]+/gi;
/** OpenAI/Anthropic-style secret keys (`sk-…`) anywhere in a string. */
const SK_KEY_PATTERN = /\bsk-[a-z0-9_-]{16,}\b/g;
/** A credential header named in text (`Authorization: …`, `x-api-key=…`). */
const CREDENTIAL_HEADER_PATTERN = /\b(authorization|x-api-key)\s*[:=]\s*["']?[^\s"',;}]+/gi;

const MAX_REDACT_DEPTH = 8;

/** Scrubs key-shaped patterns out of a string value (the value stays, keys don't). */
const scrubString = (value: string): string =>
  value
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(SK_KEY_PATTERN, REDACTED)
    .replace(CREDENTIAL_HEADER_PATTERN, '$1: [REDACTED]');

/**
 * Recursively redacts a (meta) value: credential keys → `[REDACTED]`, body
 * keys → `[CONTENT-OMITTED]`, every string scrubbed, Errors re-shaped to
 * `{ name, message, stack }` (message + stack scrubbed too — winston
 * flattens a second-argument Error into the log line, so this is where an
 * error's text can leak a key).
 */
const redactValue = (value: unknown, depth: number): unknown => {
  if (depth > MAX_REDACT_DEPTH) return undefined;
  if (typeof value === 'string') return scrubString(value);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null || value === undefined) {
    return value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: scrubString(value.message),
      stack: typeof value.stack === 'string' ? scrubString(value.stack) : undefined,
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) out[key] = REDACTED;
      else if (CONTENT_KEY.test(key)) out[key] = CONTENT_OMITTED;
      else out[key] = redactValue(item, depth + 1);
    }
    return out;
  }
  return String(value);
};

/**
 * Wraps a raw transform in a logform `Format` INSTANCE — winston's pipeline
 * and `format.combine` both require a real instance (an object with a
 * `transform` method), but the top-level `winston.format(fn)` returns a
 * curried FACTORY. Calling it (no opts) yields the instance — the
 * `format(fn)()` idiom logform's own error message recommends.
 */
const makeFormat = (transform: winston.Logform.TransformFunction): winston.Logform.Format => winston.format(transform)();

/**
 * The redaction format — applies to BOTH transports (file and console), so
 * a credential can never reach the file OR the dev console. Exported so the
 * later F3.6 sub-phases (crash handlers, the renderer `log:write` path)
 * reuse the exact same rules.
 */
export const redact = (): winston.Logform.Format =>
  makeFormat((info) => redactValue(info, 0) as winston.Logform.TransformableInfo);

/**
 * `app.getPath('logs')` + a guaranteed-existing directory, or `null` when
 * the path is unusable (see the module doc). Exported so the crash-handler
 * sub-phase can place crash dumps next to the rotating logs.
 */
export const resolveLogDir = (): string | null => {
  try {
    const dir = app.getPath('logs');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch {
    return null;
  }
};

/** True in the standard dev flow — `NODE_ENV=development` (set by `scripts/dev.mjs`). */
export const isDevelopment = (): boolean => process.env.NODE_ENV === 'development';

/**
 * The app's `debug` setting, read through a getter that `settings/`
 * registers. The dependency is INVERTED (settings owns the setting and hands
 * a synchronous read to the logger) so this module never imports `settings/`
 * — that would cycle, because `settings.ts` (like every module that creates
 * a logger at module scope) transitively imports `logging/`. Returns
 * `false` until a getter is registered (fresh import / unit tests) or when
 * the read throws (settings not ready yet). `AppSettings` has no `debug`
 * field yet, so the getter reports `false` until that setting ships.
 */
let debugSettingGetter: (() => boolean) | null = null;

/** Called by `settings/` to hand the logger a synchronous read of the (future) `debug` setting. */
export const registerDebugSettingGetter = (getter: () => boolean): void => {
  debugSettingGetter = getter;
};

const isDebugSettingOn = (): boolean => {
  if (!debugSettingGetter) return false;
  try {
    return debugSettingGetter();
  } catch {
    return false;
  }
};

/** The logger level: `debug` in dev or with the debug setting on, else `info`. */
export const resolveLogLevel = (): string => (isDevelopment() || isDebugSettingOn() ? 'debug' : 'info');

/**
 * ANSI colour per level for the dev console. Hand-rolled instead of
 * `winston.format.colorize()`: that throws (`colors[undefined] is not a
 * function`) for this logger's custom levels unless colours are registered,
 * and it pulls in `@colors/colors`, which does not survive bundling.
 */
const LEVEL_COLORS: Record<string, string> = { error: '31', warn: '33', info: '32', debug: '36' };

/** The readable dev-console line: `timestamp level (scope) message {meta}`. */
const consoleLine = (info: Record<string, unknown>): string => {
  const { level, message, scope, timestamp, ...rest } = info;
  const meta = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : '';
  const color = LEVEL_COLORS[String(level)];
  const levelText = color ? `\u001b[${color}m${String(level)}\u001b[39m` : String(level);
  return `${timestamp} ${levelText} (${String(scope ?? 'app')}) ${message}${meta}`;
};

/**
 * Every logger created by `createLogger` — retained so `flushLoggers` can
 * reach them all (see the module doc).
 */
const allLoggers = new Set<winston.Logger>();

/**
 * Creates the winston logger for one module scope — the ONLY way main
 * modules obtain a logger (see the module doc for output, levels and
 * redaction). Arrow function per repo convention.
 */
export const createLogger = (scope: string): winston.Logger => {
  // Shared prefix: timestamp → error flattening → redaction → scope stamp.
  // Each transport appends its own presentation format (json / console).
  const shared = [
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    redact(),
    makeFormat((info) => {
      info.scope = scope;
      return info;
    }),
  ];
  const transports: winston.transport[] = [];
  const logDir = resolveLogDir();
  if (logDir) {
    transports.push(
      new DailyRotateFile({
        dirname: logDir,
        filename: 'lrd-chat-%DATE%.log',
        datePattern: 'YYYY-MM-DD',
        maxSize: '10m',
        maxFiles: '14d',
        zippedArchive: true,
        format: winston.format.combine(...shared, winston.format.json()),
      }),
    );
  }
  if (isDevelopment()) {
    transports.push(
      new winston.transports.Console({
        format: winston.format.combine(...shared, winston.format.printf(consoleLine)),
      }),
    );
  }
  const logger = winston.createLogger({ levels: { ...LOG_LEVELS }, level: resolveLogLevel(), transports });
  allLoggers.add(logger);
  return logger;
};

/**
 * Awaits every pending write in the rotating file transports of all loggers
 * created via `createLogger`: each file transport's stream is ended and its
 * `finish` awaited, which guarantees the buffered lines are on disk. Closing
 * is TERMINAL — a transport cannot write after it, so call this only on the
 * exit paths (`before-quit`, fatal-error exit). The dev console transport
 * writes synchronously and is skipped. Never rejects: a transport that
 * cannot be closed is simply skipped — a flush failure must never block
 * exit.
 */
export const flushLoggers = (): Promise<void> => {
  const fileTransports: DailyRotateFile[] = [];
  for (const logger of allLoggers) {
    for (const transport of logger.transports) {
      if (transport instanceof DailyRotateFile) {
        fileTransports.push(transport);
      }
    }
  }
  if (fileTransports.length === 0) return Promise.resolve();
  return Promise.all(
    fileTransports.map(
      (transport) =>
        new Promise<void>((resolve) => {
          transport.once('finish', () => resolve());
          try {
            transport.close?.();
          } catch {
            resolve();
          }
        }),
    ),
  ).then(() => undefined);
};

/**
 * The logger scope for renderer-routed errors (F3.6) — a `window` error or
 * unhandled promise rejection the GUI forwards over `log:write` (see
 * `LOG_EVENTS`). A fixed scope, created once at module scope, so those lines
 * are greppable (`scope: "renderer"`) alongside every other main-process line.
 */
const rendererLogger = createLogger('renderer');

/**
 * The `log:write` channel — the GUI's `useErrorBoundary` hook routes a
 * renderer-side error here so it lands in the rotating log file through the
 * SAME redacting logger every main module uses. Wired by `registerEvents` from
 * `ipc/ipc.registry.ts` — the registry loop's fail-closed sender-frame check is
 * INHERITED, so there is no separate sender check in this handler. `stack` is
 * optional (a rejection reason that isn't an `Error` has none).
 */
export const LOG_EVENTS = defineEvents([
  {
    channel: 'log:write',
    handler: (entry: RendererLogEntry): void => {
      rendererLogger.error(`Renderer ${entry.source}: ${entry.message}`, { stack: entry.stack });
    },
  },
]);
