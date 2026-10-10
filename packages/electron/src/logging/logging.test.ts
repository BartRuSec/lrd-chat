import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import winston from 'winston';

/**
 * Unit tests for the main-process logger (F3.6 sub-phase a). The `electron`
 * mock points `app.getPath('logs')` at a real temp dir so the rotating file
 * transport writes a genuine file we can assert on. The logger never imports
 * `settings/` (the `debug`-setting read is handed in via
 * `registerDebugSettingGetter`), so no settings mock is needed. NODE_ENV is
 * `test` here, so `createLogger` produces the non-dev shape: file transport
 * only, level `info`.
 */

const mockLogsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-chat-logging-'));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => mockLogsDir) },
}));

const { createLogger, redact, flushLoggers, LOG_LEVELS } = await import('./logging.js');

const SK_KEY = 'sk-0123456789abcdef0123456789abcdef';

/** Today in the local timezone, formatted the way `datePattern: 'YYYY-MM-DD'` does. */
const todayStamp = (): string => {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** The rotating log file for today in the mocked logs dir. */
const readLogLines = async (): Promise<Array<Record<string, unknown>>> => {
  // The stream flushes shortly after the write — give it a tick.
  await new Promise((resolve) => setTimeout(resolve, 100));
  const file = path.join(mockLogsDir, `lrd-chat-${todayStamp()}.log`);
  if (!fs.existsSync(file)) throw new Error(`log file not created: ${file}`);
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
};

beforeEach(() => {
  process.env.NODE_ENV = 'test';
});

afterEach(() => {
  for (const name of fs.readdirSync(mockLogsDir)) fs.rmSync(path.join(mockLogsDir, name), { force: true });
});

describe('LOG_LEVELS', () => {
  it('is exactly error/warn/info/debug, most severe first', () => {
    expect(LOG_LEVELS).toEqual({ error: 0, warn: 1, info: 2, debug: 3 });
  });
});

describe('redact()', () => {
  const apply = (info: winston.Logform.TransformableInfo): Record<string, unknown> =>
    redact().transform(info, {} as never) as unknown as Record<string, unknown>;

  it('replaces credential-valued keys with [REDACTED] (incl. nested Authorization headers)', () => {
    const out = apply({
      level: 'error',
      message: 'connect failed',
      apiKey: SK_KEY,
      headers: { Authorization: `Bearer ${SK_KEY}` },
      nested: { clientSecret: 'hunter2' },
    });
    expect(out.apiKey).toBe('[REDACTED]');
    expect(out.headers).toEqual({ Authorization: '[REDACTED]' });
    expect(out.nested).toEqual({ clientSecret: '[REDACTED]' });
    // Non-sensitive keys pass through untouched.
    expect(out.message).toBe('connect failed');
    expect(out.level).toBe('error');
  });

  it('scrubs Bearer / sk- key shapes out of the message string itself', () => {
    const out = apply({
      level: 'error',
      message: `request failed with Authorization: Bearer ${SK_KEY} and key ${SK_KEY}`,
    });
    expect(out.message).not.toContain(SK_KEY);
    expect(String(out.message)).toContain('[REDACTED]');
  });

  it('omits chat-message bodies and file contents named in meta', () => {
    const out = apply({
      level: 'info',
      message: 'classifying session',
      content: 'the full chat message body',
      fileContent: 'the full file content',
      body: 'a request body',
      sessionId: 's1',
    });
    expect(out.content).toBe('[CONTENT-OMITTED]');
    expect(out.fileContent).toBe('[CONTENT-OMITTED]');
    expect(out.body).toBe('[CONTENT-OMITTED]');
    // Ordinary fields (including a session id) are not content — they stay.
    expect(out.sessionId).toBe('s1');
    expect(out.message).toBe('classifying session');
  });

  it('reshapes Errors so a key in the message or stack is scrubbed', () => {
    const err = new Error(`token ${SK_KEY} rejected`);
    err.stack = `Error: token ${SK_KEY} rejected\n    at leak (${SK_KEY})`;
    const out = apply({ level: 'error', message: 'boom', err });
    expect(JSON.stringify(out)).not.toContain(SK_KEY);
    expect(out.err).toEqual({
      name: 'Error',
      message: 'token [REDACTED] rejected',
      stack: expect.stringContaining('[REDACTED]'),
    });
  });
});

describe('createLogger()', () => {
  it('writes JSON lines with scope/level/message/timestamp under app.getPath("logs")', async () => {
    const log = createLogger('unit-scope');
    log.info('hello files', { sessionId: 's1' });

    const [line] = await readLogLines();
    expect(line).toMatchObject({ level: 'info', message: 'hello files', scope: 'unit-scope', sessionId: 's1' });
    expect(typeof line.timestamp).toBe('string');
  });

  it('redacts what reaches the FILE (key values and bodies never land on disk)', async () => {
    const log = createLogger('unit-redact');
    log.error('connect failed', {
      apiKey: SK_KEY,
      headers: { Authorization: `Bearer ${SK_KEY}` },
      content: 'chat body must not be written',
    });

    const [line] = await readLogLines();
    expect(JSON.stringify(line)).not.toContain(SK_KEY);
    expect(line.apiKey).toBe('[REDACTED]');
    expect(line.content).toBe('[CONTENT-OMITTED]');
  });

  it('flattens a second-argument Error into scrubbed message + stack (no key leak)', async () => {
    const log = createLogger('unit-error');
    log.error('AI stream failed:', new Error(`upstream returned key ${SK_KEY}`));

    const [line] = await readLogLines();
    expect(JSON.stringify(line)).not.toContain(SK_KEY);
    expect(String(line.message)).toContain('[REDACTED]');
  });

  it('defaults to level "info" (file transport only) outside development', async () => {
    const log = createLogger('unit-level');
    expect(log.level).toBe('info');
    // One transport: the rotating file (no console transport outside dev).
    expect(Object.keys(log.transports)).toHaveLength(1);
    log.debug('must not be written at info level');
    const lines = await readLogLines();
    expect(lines.some((line) => line.message === 'must not be written at info level')).toBe(false);
  });

  it('goes to level "debug" only when settings/ registers a getter reporting on', async () => {
    vi.resetModules();
    const fresh = await import('./logging.js');
    // Fresh module: no getter registered yet (and NODE_ENV=test) → info.
    expect(fresh.resolveLogLevel()).toBe('info');
    // settings/ hands the logger a synchronous read of the (future) `debug`
    // setting → debug.
    fresh.registerDebugSettingGetter(() => true);
    expect(fresh.resolveLogLevel()).toBe('debug');
    expect(fresh.createLogger('unit-debug').level).toBe('debug');
    // A getter reporting off (or a throwing read) resolves back to info.
    fresh.registerDebugSettingGetter(() => false);
    expect(fresh.resolveLogLevel()).toBe('info');
    fresh.registerDebugSettingGetter(() => {
      throw new Error('settings not ready');
    });
    expect(fresh.resolveLogLevel()).toBe('info');
  });

  it('goes to level "debug" and gains a console transport when NODE_ENV=development', async () => {
    process.env.NODE_ENV = 'development';
    vi.resetModules();
    try {
      const fresh = await import('./logging.js');
      // dev → debug regardless of the (unregistered) debug-setting getter.
      expect(fresh.resolveLogLevel()).toBe('debug');
      const log = fresh.createLogger('unit-dev');
      expect(log.level).toBe('debug');
      // Two transports: rotating file + dev console.
      expect(Object.keys(log.transports)).toHaveLength(2);
    } finally {
      process.env.NODE_ENV = 'test';
      vi.resetModules();
      const reset = await import('./logging.js');
      expect(reset.resolveLogLevel()).toBe('info');
    }
  });
});

describe('log:write (renderer error routing)', () => {
  // Runs before the `flushLoggers()` describe on purpose: that describe closes
  // every logger's file transport (terminal), and `LOG_EVENTS`' handler writes
  // through the module-scope `renderer` logger the initial import created.
  it('writes a redacted, scope-stamped line for a renderer-routed error', async () => {
    // Use a FRESH module (post-churn): the dev test above calls `vi.resetModules()`,
    // and a pre-churn `renderer` logger's rotating-file transport goes quiet once
    // other scopes' transports have claimed the shared audit file. Re-importing
    // gives a `renderer` logger created cleanly, mirroring production (one set of
    // module-scope loggers, no churn).
    vi.resetModules();
    const mod = await import('./logging.js');
    const writeLog = mod.LOG_EVENTS.find((e) => e.channel === 'log:write')?.handler;
    if (!writeLog) throw new Error('log:write handler not found');
    writeLog({ source: 'window.onerror', message: `renderer blew up with key ${SK_KEY}`, stack: `at leak (${SK_KEY})` });

    const lines = await readLogLines();
    const line = lines.find((l) => l.scope === 'renderer');
    expect(line).toBeDefined();
    expect(line).toMatchObject({ level: 'error', scope: 'renderer' });
    // The credential is scrubbed out of BOTH the message and the stack.
    expect(JSON.stringify(line)).not.toContain(SK_KEY);
    expect(String(line?.message)).toContain('[REDACTED]');
    expect(String(line?.stack)).toContain('[REDACTED]');
  });
});

describe('flushLoggers()', () => {
  /** The rotating log file for today in the mocked logs dir (synchronous read). */
  const readLogFile = (): string => {
    const file = path.join(mockLogsDir, `lrd-chat-${todayStamp()}.log`);
    if (!fs.existsSync(file)) throw new Error(`log file not created: ${file}`);
    return fs.readFileSync(file, 'utf8');
  };

  it('guarantees buffered lines are on disk — no tick-sleep race (the exit-path drain)', async () => {
    const log = createLogger('unit-flush-drain');
    log.info('drain me');
    await flushLoggers();

    // No `setTimeout` here on purpose: `finish` was awaited, so the line is
    // on disk the moment the flush resolves.
    expect(readLogFile()).toContain('drain me');
  });

  it('is idempotent and terminal — a second flush resolves, and the logger can no longer write', async () => {
    const log = createLogger('unit-flush-twice');
    log.info('first line');
    await flushLoggers();
    await expect(flushLoggers()).resolves.toBeUndefined();

    // Closing the transport is terminal: this line never reaches the file.
    log.info('must not appear');
    expect(readLogFile()).toContain('first line');
    expect(readLogFile()).not.toContain('must not appear');
  });
});