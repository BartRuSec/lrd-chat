import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';

/**
 * The app-quit cleanup in `main.ts`'s `before-quit` handler (F2.3):
 * preventDefault once → abort all turns → bounded `disconnectAll` →
 * embeddings worker shutdown → sweep → `closeDb` → flush logs (F3.6b) →
 * `app.quit`; the F3.6b crash handlers (process/app level) and the
 * `did-fail-load` webContents handler; and the F3.2 security hardening.
 * `main.ts` is re-imported fresh per test (`vi.resetModules()`) because the
 * handler's "preventDefault only once" state lives at module level; every
 * mocked dependency is a module-level `vi.fn` so the mock factories re-run
 * against the same fn objects and call-order assertions survive the
 * re-import. `app.whenReady` stays pending except in the window test, which
 * resolves it on demand so the startup body (window creation) runs there —
 * elsewhere only the listener registrations matter.
 */

const mockAbortAllTurns = vi.fn();
const mockCloseDb = vi.fn();
const mockSweepWorkspace = vi.fn();
const mockSweepStaleWorkspaces = vi.fn();
const mockShutdownEmbeddings = vi.fn();
const mockDisconnectAll = vi.fn(async () => {});
const mockMcpConnect = vi.fn(async () => {});
const mockGetAllMcpServers = vi.fn((): unknown[] => []);
const mockLoadLoginShellEnv = vi.fn(async () => {});
const mockLoadApiKey = vi.fn((): string | null => null);
const mockRefreshConnectionState = vi.fn();
const mockOnConnectionSettingsChanged = vi.fn();
const mockAppOn = vi.fn();
const mockAppQuit = vi.fn();
const mockSetPermissionRequestHandler = vi.fn();
const mockOnHeadersReceived = vi.fn();

// `main.ts` logs through the F3.6 module logger, not `console` — stub it so
// the "the failure is logged" assertions target the logger's `error`/`warn`
// calls. `flushLoggers` is the F3.6b drain the quit / fatal-exit paths await.
const mockLogError = vi.fn();
const mockLogWarn = vi.fn();
const mockFlushLoggers = vi.fn(() => Promise.resolve());
vi.mock('./logging/logging.js', () => ({
  createLogger: vi.fn(() => ({ error: mockLogError, warn: mockLogWarn, info: vi.fn(), debug: vi.fn() })),
  flushLoggers: mockFlushLoggers,
}));

/**
 * Resolves `main.ts`'s `app.whenReady()` on demand — the window test needs
 * the startup body to run (window creation); every other test leaves it
 * pending (as before, so the startup body must not run there).
 */
const whenReadyResolvers: Array<() => void> = [];

/**
 * Mirrors real Electron: `session.defaultSession` throws until the app is
 * ready. Reset on every `app.whenReady()` call (each fresh `main.ts` import),
 * set when a test resolves it — so an access at module load fails the suite.
 */
let appReady = false;

/**
 * A `BrowserWindow` double with a capturing `webContents` — the only
 * window-facing surface the window test needs. `main.ts` does
 * `new BrowserWindow({...})` and `BrowserWindow.getAllWindows()`.
 */
class MockBrowserWindow {
  static instances: MockBrowserWindow[] = [];
  static getAllWindows = vi.fn(() => []);
  webContents = { on: vi.fn(), setWindowOpenHandler: vi.fn() };
  on = vi.fn();
  once = vi.fn();
  show = vi.fn();
  hide = vi.fn();
  focus = vi.fn();
  restore = vi.fn();
  isMinimized = vi.fn(() => false);
  isFullScreen = vi.fn(() => false);
  setFullScreen = vi.fn();
  loadFile = vi.fn();
  loadURL = vi.fn();
  constructor(_options?: unknown) {
    MockBrowserWindow.instances.push(this);
  }
}

// `process` is not mocked: spy on `on` to capture the F3.6b crash handlers
// `main.ts` registers at import time, and on `exit` so a captured handler
// can be invoked in a test without killing the Vitest worker.
const mockProcessOn = vi.spyOn(process, 'on');
const mockProcessExit = vi.spyOn(process, 'exit').mockImplementation(
  (() => undefined) as unknown as (code?: string | number | null | undefined) => never,
);

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    disableHardwareAcceleration: vi.fn(),
    whenReady: () => {
      appReady = false;
      return new Promise<void>((resolve) =>
        whenReadyResolvers.push(() => {
          appReady = true;
          resolve();
        }),
      );
    },
    on: mockAppOn,
    quit: mockAppQuit,
  },
  BrowserWindow: MockBrowserWindow,
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  shell: { openExternal: vi.fn() },
  session: {
    get defaultSession() {
      if (!appReady) throw new TypeError('Session can only be received when app is ready');
      return {
        setPermissionRequestHandler: mockSetPermissionRequestHandler,
        webRequest: { onHeadersReceived: mockOnHeadersReceived },
      };
    },
  },
}));

vi.mock('./menu/menu.js', () => ({ installAppMenu: vi.fn() }));
vi.mock('./ipc/ipc.registry.js', () => ({ registerAllHandlers: vi.fn() }));
vi.mock('./ai/ai.js', () => ({
  refreshConnectionState: mockRefreshConnectionState,
  abortAllTurns: mockAbortAllTurns,
}));
// F4.2c: `main.ts` imports the settings module directly for the re-probe hook
// — mock it (the real `settings.ts` drags in electron-store/safeStorage and
// calls `registerDebugSettingGetter` at module scope, which this suite's
// `logging` mock does not provide).
vi.mock('./settings/settings.js', () => ({
  touchSecureStorage: mockLoadApiKey,
  onConnectionSettingsChanged: mockOnConnectionSettingsChanged,
}));
vi.mock('./db/db.js', () => ({ closeDb: mockCloseDb }));
vi.mock('./mcp/mcp.data.js', () => ({ getAllMcpServers: mockGetAllMcpServers }));
vi.mock('./shellenv/shellenv.js', () => ({ loadLoginShellEnv: mockLoadLoginShellEnv }));
vi.mock('./messages/messages.js', () => ({ recoverInterruptedGenerations: vi.fn() }));
vi.mock('./mcp/mcp.js', () => ({
  mcpManager: { connect: mockMcpConnect, disconnectAll: mockDisconnectAll },
  sweepWorkspace: mockSweepWorkspace,
  sweepStaleWorkspaces: mockSweepStaleWorkspaces,
}));
vi.mock('./embeddings/embeddings.js', () => ({ shutdown: mockShutdownEmbeddings }));

/**
 * `main.ts` (F3.6b) registers REAL `process` listeners at import time. The
 * initial import (below) does so before the first `vi.clearAllMocks()` can
 * wipe the spy's call history, so its registrations are remembered here for
 * the `afterEach` that removes them (see below).
 */
let initialProcessRegistrations: Array<[string, unknown]> = [];

const { MCP_DISCONNECT_TIMEOUT_MS, LOG_FLUSH_TIMEOUT_MS, getCsp } = await import('./main.js');

// Remember the initial import's REAL `process` listener registrations (see above).
initialProcessRegistrations = mockProcessOn.mock.calls
  .filter((call) => call[0] === 'uncaughtException' || call[0] === 'unhandledRejection')
  .map((call) => [String(call[0]), call[1]]);

type BeforeQuitListener = (event: { preventDefault: ReturnType<typeof vi.fn> }) => void;

const getBeforeQuitHandler = (): BeforeQuitListener => {
  const registration = mockAppOn.mock.calls.find((call: unknown[]) => call[0] === 'before-quit');
  if (!registration) throw new Error('before-quit handler not registered');
  return registration[1] as BeforeQuitListener;
};

/**
 * `main.ts` (F3.6b) registers REAL `process` listeners at import time. Remove
 * the ones each import captured, so a genuine uncaught exception in this
 * worker is still reported by Vitest instead of being swallowed by the app's
 * fatal-exit handler. `initialProcessRegistrations` covers the import that
 * happened before the first `vi.clearAllMocks()` (see its declaration above).
 */
afterEach(() => {
  const registrations = [...mockProcessOn.mock.calls, ...initialProcessRegistrations];
  for (const [event, handler] of registrations) {
    if (event === 'uncaughtException' || event === 'unhandledRejection') {
      process.removeListener(event, handler as NodeJS.UncaughtExceptionListener);
    }
  }
});

/**
 * The `process` spies are worker globals, not module state — restore them
 * when this file is done so a later test file in the same worker gets the
 * REAL `process.on` / `process.exit` back.
 */
afterAll(() => {
  mockProcessOn.mockRestore();
  mockProcessExit.mockRestore();
});

type ProcessListener = (...args: unknown[]) => void;

const getProcessHandler = (event: 'uncaughtException' | 'unhandledRejection'): ProcessListener => {
  const registration = mockProcessOn.mock.calls.find((call) => call[0] === event);
  if (!registration) throw new Error(`${event} handler not registered`);
  return registration[1] as ProcessListener;
};

const getAppHandler = (event: string): ProcessListener => {
  const registration = mockAppOn.mock.calls.find((call: unknown[]) => call[0] === event);
  if (!registration) throw new Error(`${event} handler not registered`);
  return registration[1] as ProcessListener;
};

/** One macrotask tick — every step of the cleanup chain resolves on microtasks. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('before-quit cleanup (F2.3)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    // `clearAllMocks` keeps implementations — restore the defaults explicitly.
    mockDisconnectAll.mockResolvedValue(undefined);
    mockShutdownEmbeddings.mockImplementation(() => {});
    mockFlushLoggers.mockImplementation(() => Promise.resolve());
    vi.resetModules();
    // `main.ts` registers its listeners during import.
    await import('./main.js');
  });

  it('prevents the default quit, then runs the cleanup in order: abort turns → disconnectAll → worker shutdown → sweep → closeDb → flush logs → quit', async () => {
    const handler = getBeforeQuitHandler();
    const event = { preventDefault: vi.fn() };

    handler(event);
    await flush();

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    const callOrder = (mock: { mock: { invocationCallOrder: number[] } }): number => mock.mock.invocationCallOrder[0];
    const order = [
      mockAbortAllTurns,
      mockDisconnectAll,
      mockShutdownEmbeddings,
      mockSweepWorkspace,
      mockCloseDb,
      mockFlushLoggers,
      mockAppQuit,
    ].map(callOrder);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('prevents the default only ONCE — a re-fired before-quit during/after cleanup does not re-run it', async () => {
    const handler = getBeforeQuitHandler();
    const event1 = { preventDefault: vi.fn() };
    const event2 = { preventDefault: vi.fn() };

    handler(event1);
    await flush();
    // A second quit attempt (double Cmd-Q, or the handler's own app.quit()
    // re-firing before-quit) must pass through without re-running cleanup.
    handler(event2);
    await flush();

    expect(event1.preventDefault).toHaveBeenCalledTimes(1);
    expect(event2.preventDefault).not.toHaveBeenCalled();
    expect(mockAbortAllTurns).toHaveBeenCalledTimes(1);
    expect(mockDisconnectAll).toHaveBeenCalledTimes(1);
    expect(mockShutdownEmbeddings).toHaveBeenCalledTimes(1);
    expect(mockCloseDb).toHaveBeenCalledTimes(1);
    expect(mockAppQuit).toHaveBeenCalledTimes(1);
  });

  it('bounds a wedged disconnectAll by the timeout — logs it, and still closes the DB and quits', async () => {
    mockDisconnectAll.mockReturnValue(new Promise(() => {})); // never settles
    vi.useFakeTimers();
    try {
      const handler = getBeforeQuitHandler();
      const event = { preventDefault: vi.fn() };

      handler(event);
      expect(mockCloseDb).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(MCP_DISCONNECT_TIMEOUT_MS);

      expect(mockCloseDb).toHaveBeenCalled();
      expect(mockAppQuit).toHaveBeenCalled();
      expect(mockLogError).toHaveBeenCalledWith(
        `MCP disconnectAll did not finish within ${MCP_DISCONNECT_TIMEOUT_MS}ms — proceeding with quit`,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('a cleanup-step failure is logged but still closes the DB and quits', async () => {
    mockShutdownEmbeddings.mockImplementation(() => {
      throw new Error('worker kill failed');
    });
    const handler = getBeforeQuitHandler();
    const event = { preventDefault: vi.fn() };
    handler(event);
    await flush();

    expect(mockLogError).toHaveBeenCalledWith('Quit cleanup failed:', expect.any(Error));
    expect(mockCloseDb).toHaveBeenCalled();
    expect(mockAppQuit).toHaveBeenCalled();
  });
});

/**
 * App-level security hardening (F3.2): every permission request is denied
 * and the environment-appropriate CSP is injected into response headers.
 * `main.ts` registers the handlers during import, so the same re-import
 * dance as above keeps the latest registration in focus.
 */
const parseCsp = (csp: string): Record<string, string> => {
  const directives: Record<string, string> = {};
  for (const part of csp.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, ...sources] = trimmed.split(' ');
    directives[name] = sources.join(' ');
  }
  return directives;
};

type PermissionHandler = (
  webContents: unknown,
  permission: string,
  callback: (permissionGranted: boolean) => void,
  details: unknown,
) => void;

type HeadersReceivedListener = (
  details: { responseHeaders?: Record<string, string | string[]> },
  callback: (response: { responseHeaders?: Record<string, string | string[]> }) => void,
) => void;

describe('app security hardening (F3.2)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    // `main.ts` installs the security handlers once the app is ready —
    // NOT at import (`session.defaultSession` throws before that).
    await import('./main.js');
    const resolve = whenReadyResolvers[whenReadyResolvers.length - 1];
    if (!resolve) throw new Error('app.whenReady was not called');
    resolve();
    await flush();
  });

  it('denies every permission request — including geolocation, which Electron 43 routes through the unified handler', () => {
    const calls = mockSetPermissionRequestHandler.mock.calls;
    const call = calls[calls.length - 1];
    if (!call) throw new Error('permission request handler not registered');
    const handler = call[0] as PermissionHandler;

    const callback = vi.fn();
    const permissions = ['clipboard-read', 'geolocation', 'media', 'notifications', 'pointerLock', 'openExternal'];
    for (const permission of permissions) {
      handler({}, permission, callback, {});
    }

    expect(callback).toHaveBeenCalledTimes(permissions.length);
    for (const [granted] of callback.mock.calls) {
      expect(granted).toBe(false);
    }
  });

  it('injects the (dev) CSP into response headers, preserving existing headers', () => {
    const calls = mockOnHeadersReceived.mock.calls;
    const call = calls[calls.length - 1];
    if (!call) throw new Error('onHeadersReceived listener not registered');
    const listener = call[0] as HeadersReceivedListener;

    const callback = vi.fn();
    listener({ responseHeaders: { 'X-Existing': ['kept'] } }, callback);

    expect(callback).toHaveBeenCalledWith({
      responseHeaders: {
        'X-Existing': ['kept'],
        'Content-Security-Policy': [getCsp(false)],
      },
    });
  });

  it('branches the CSP on the packaged flag — dev gets the HMR relaxations, packaged stays strict', () => {
    const dev = getCsp(false);
    const packaged = getCsp(true);

    expect(parseCsp(dev)['script-src']).toBe("'self' 'unsafe-inline' 'unsafe-eval'");
    expect(parseCsp(dev)['connect-src']).toBe("'self' ws://localhost:5173");

    expect(parseCsp(packaged)['script-src']).toBe("'self'");
    expect(packaged).not.toContain('unsafe-eval');
    // The one packaged relaxation — MUI/emotion <style> injection and
    // Shiki/react-markdown inline style="" attributes.
    expect(parseCsp(packaged)['style-src']).toBe("'self' 'unsafe-inline'");

    for (const csp of [dev, packaged]) {
      expect(parseCsp(csp)['default-src']).toBe("'self'");
      expect(parseCsp(csp)['img-src']).toBe("'self' data: blob:");
      expect(parseCsp(csp)['font-src']).toBe("'self'");
    }
    expect(parseCsp(packaged)['connect-src']).toBe("'self'");
  });
});

/**
 * Crash handlers (F3.6b): `uncaughtException` / `unhandledRejection` (process
 * level) and `render-process-gone` / `child-process-gone` (app level) are
 * registered at import time and routed through the module logger. The fatal
 * handlers exit 1 only AFTER the logger flush; the flush is bounded so a
 * wedged transport cannot hold the exit hostage.
 */
describe('crash handlers (F3.6b)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mockFlushLoggers.mockImplementation(() => Promise.resolve());
    whenReadyResolvers.length = 0;
    vi.resetModules();
    // `main.ts` registers its listeners during import.
    await import('./main.js');
  });

  it('uncaughtException: logs through the logger and exits 1 only AFTER the logger flush', async () => {
    const handler = getProcessHandler('uncaughtException');
    const error = new Error('fatal kaboom');

    handler(error);
    await flush();

    expect(mockLogError).toHaveBeenCalledWith('Fatal uncaught exception — exiting:', error);
    expect(mockFlushLoggers).toHaveBeenCalledTimes(1);
    expect(mockProcessExit).toHaveBeenCalledWith(1);
    // The exit is strictly AFTER the flush resolved — otherwise the crash
    // log lines would still be in the transport buffer and lost with them.
    const flushOrder = mockFlushLoggers.mock.invocationCallOrder[0];
    const exitOrder = mockProcessExit.mock.invocationCallOrder[0];
    if (flushOrder === undefined || exitOrder === undefined) throw new Error('flush or exit was not called');
    expect(flushOrder).toBeLessThan(exitOrder);
  });

  it('unhandledRejection: logs the reason through the logger and exits 1 only AFTER the logger flush', async () => {
    const handler = getProcessHandler('unhandledRejection');
    const reason = new Error('rejection kaboom');

    handler(reason, Promise.resolve());
    await flush();

    expect(mockLogError).toHaveBeenCalledWith('Fatal unhandled promise rejection — exiting:', reason);
    expect(mockProcessExit).toHaveBeenCalledWith(1);
  });

  it('a wedged logger flush does not hold the fatal exit hostage — bounded by LOG_FLUSH_TIMEOUT_MS', async () => {
    mockFlushLoggers.mockImplementation(() => new Promise(() => {})); // never settles
    vi.useFakeTimers();
    try {
      const handler = getProcessHandler('uncaughtException');
      handler(new Error('fatal kaboom'));
      expect(mockProcessExit).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(LOG_FLUSH_TIMEOUT_MS);

      expect(mockProcessExit).toHaveBeenCalledWith(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('render-process-gone: logs the reason and exit code (the app-level listener also gets the webContents)', () => {
    const handler = getAppHandler('render-process-gone');

    handler({}, {}, { reason: 'crashed', exitCode: 134 });

    expect(mockLogError).toHaveBeenCalledWith('Renderer process gone:', { reason: 'crashed', exitCode: 134 });
  });

  it('child-process-gone: logs the process type, reason and exit code (the embeddings utility worker lands here)', () => {
    const handler = getAppHandler('child-process-gone');

    handler({}, { type: 'Utility', reason: 'crashed', exitCode: 1 });

    expect(mockLogWarn).toHaveBeenCalledWith('Child process gone:', { type: 'Utility', reason: 'crashed', exitCode: 1 });
  });
});

/**
 * `did-fail-load` (F3.6b): registered on the window's `webContents` (BrowserWindow
 * does not re-declare the event in the Electron typings) and logging the URL
 * that ACTUALLY failed — the event's `validatedURL` — so a packaged build
 * logs the bundled `file://` path, not the dev-server URL.
 */
describe('window load failure (F3.6b)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    whenReadyResolvers.length = 0;
    MockBrowserWindow.instances.length = 0;
    vi.resetModules();
    // `main.ts` registers its listeners during import.
    await import('./main.js');
  });

  it('logs the URL that actually failed (validatedURL) — the packaged file:// path, not the dev server', async () => {
    // Let the (mocked) app become ready so the startup body creates the window.
    const resolve = whenReadyResolvers[whenReadyResolvers.length - 1];
    if (!resolve) throw new Error('app.whenReady was not called');
    resolve();
    await flush();

    const win = MockBrowserWindow.instances[MockBrowserWindow.instances.length - 1];
    if (!win) throw new Error('window was not created');
    const registration = win.webContents.on.mock.calls.find((call) => call[0] === 'did-fail-load');
    if (!registration) throw new Error('did-fail-load handler not registered');
    const listener = registration[1] as (
      _event: unknown,
      _errorCode: number,
      errorDescription: string,
      validatedURL: string,
      _isMainFrame: boolean,
      _frameProcessId: number,
      _frameRoutingId: number,
    ) => void;

    const packagedUrl = 'file:///Applications/LRD%20Chat.app/Contents/Resources/gui/dist/index.html';
    listener({}, -108, 'ERR_FAILED', packagedUrl, true, 1, 2);

    expect(mockLogError).toHaveBeenCalledWith('Failed to load:', { url: packagedUrl, errorDescription: 'ERR_FAILED' });
  });
});

/**
 * Window lifecycle: on macOS the close button HIDES the window and `activate`
 * shows the same one again (no destroyed-and-rebuilt renderer); a real quit,
 * and every other platform, closes normally.
 */
describe('window lifecycle — hide on close (macOS)', () => {
  const realPlatform = process.platform;
  const setPlatform = (platform: string): void => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  };

  /** Boots `main.ts` fresh, lets the app become ready and returns the window it created. */
  const bootWindow = async (): Promise<MockBrowserWindow> => {
    vi.clearAllMocks();
    whenReadyResolvers.length = 0;
    MockBrowserWindow.instances.length = 0;
    vi.resetModules();
    await import('./main.js');
    const resolve = whenReadyResolvers[whenReadyResolvers.length - 1];
    if (!resolve) throw new Error('app.whenReady was not called');
    resolve();
    await flush();
    const win = MockBrowserWindow.instances[MockBrowserWindow.instances.length - 1];
    if (!win) throw new Error('window was not created');
    return win;
  };

  const closeHandler = (win: MockBrowserWindow): ((event: { preventDefault: () => void }) => void) => {
    const registration = win.on.mock.calls.find((call) => call[0] === 'close');
    if (!registration) throw new Error('close handler not registered');
    return registration[1] as (event: { preventDefault: () => void }) => void;
  };

  afterEach(() => setPlatform(realPlatform));

  it('darwin: the close button hides the window instead of destroying it', async () => {
    setPlatform('darwin');
    const win = await bootWindow();
    const event = { preventDefault: vi.fn() };

    closeHandler(win)(event);

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(win.hide).toHaveBeenCalledTimes(1);
  });

  it('darwin: a full-screen window leaves full-screen first, then hides (no black Space left behind)', async () => {
    setPlatform('darwin');
    const win = await bootWindow();
    win.isFullScreen.mockReturnValue(true);
    const event = { preventDefault: vi.fn() };

    closeHandler(win)(event);

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(win.setFullScreen).toHaveBeenCalledWith(false);
    expect(win.hide).not.toHaveBeenCalled();
    const left = win.once.mock.calls.find((call) => call[0] === 'leave-full-screen');
    if (!left) throw new Error('leave-full-screen listener not registered');
    (left[1] as () => void)();
    expect(win.hide).toHaveBeenCalledTimes(1);
  });

  it('darwin: once a quit is under way the window closes for real', async () => {
    setPlatform('darwin');
    const win = await bootWindow();
    getBeforeQuitHandler()({ preventDefault: vi.fn() }); // sets `quitting`
    await flush();
    const event = { preventDefault: vi.fn() };

    closeHandler(win)(event);

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(win.hide).not.toHaveBeenCalled();
  });

  it('other platforms: closing the window is untouched (the last window quits the app)', async () => {
    setPlatform('win32');
    const win = await bootWindow();
    const event = { preventDefault: vi.fn() };

    closeHandler(win)(event);

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(win.hide).not.toHaveBeenCalled();
  });

  it('activate shows and focuses the existing (hidden) window — no second window is created', async () => {
    const win = await bootWindow();
    MockBrowserWindow.getAllWindows.mockReturnValue([win] as never);
    const created = MockBrowserWindow.instances.length;

    getAppHandler('activate')();

    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);
    expect(MockBrowserWindow.instances).toHaveLength(created);
    MockBrowserWindow.getAllWindows.mockReturnValue([] as never);
  });

  it('activate restores a minimized window before showing it', async () => {
    const win = await bootWindow();
    win.isMinimized.mockReturnValue(true);
    MockBrowserWindow.getAllWindows.mockReturnValue([win] as never);

    getAppHandler('activate')();

    expect(win.restore).toHaveBeenCalledTimes(1);
    expect(win.show).toHaveBeenCalledTimes(1);
    MockBrowserWindow.getAllWindows.mockReturnValue([] as never);
  });

  it('activate creates a window only when none exists', async () => {
    const win = await bootWindow();
    MockBrowserWindow.getAllWindows.mockReturnValue([] as never);
    const created = MockBrowserWindow.instances.length;

    getAppHandler('activate')();

    expect(MockBrowserWindow.instances).toHaveLength(created + 1);
    expect(win.show).not.toHaveBeenCalled();
  });
});

/**
 * The settings→main re-probe hook (F4.2c): `main.ts` wires the `settings.ts`
 * hook to `refreshConnectionState` at startup — the settings side of the old
 * settings↔ai cycle, now broken (no settings→ai import).
 */
describe('settings re-probe wiring (F4.2c)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    whenReadyResolvers.length = 0;
    vi.resetModules();
    await import('./main.js');
    const resolve = whenReadyResolvers[whenReadyResolvers.length - 1];
    if (!resolve) throw new Error('app.whenReady was not called');
    resolve();
    await flush();
  });

  it('installs onConnectionSettingsChanged with a listener that fires refreshConnectionState', () => {
    expect(mockOnConnectionSettingsChanged).toHaveBeenCalledTimes(1);
    const listener = mockOnConnectionSettingsChanged.mock.calls[0]?.[0] as (() => void) | undefined;
    expect(typeof listener).toBe('function');
    if (!listener) return;
    // The startup body already fired the first probe — the hook must fire a
    // further one when a connection-relevant settings write happens.
    const before = mockRefreshConnectionState.mock.calls.length;
    listener();
    expect(mockRefreshConnectionState.mock.calls.length).toBe(before + 1);
  });
});
/**
 * Login-shell env: kicked off once the app is ready and secure storage has
 * been read, and only the MCP auto-connect waits for it — a Dock-launched app
 * must not spawn a stdio server before it has the user's real PATH.
 */
describe('login-shell environment', () => {
  it('starts MCP auto-connect only after the login-shell env has loaded', async () => {
    vi.clearAllMocks();
    whenReadyResolvers.length = 0;
    vi.resetModules();
    let finishEnv: () => void = () => {};
    mockLoadLoginShellEnv.mockImplementationOnce(() => new Promise<void>((resolve) => { finishEnv = resolve; }));
    mockGetAllMcpServers.mockReturnValueOnce([{ id: 'srv-1', enabled: true }, { id: 'srv-2', enabled: false }]);

    await import('./main.js');
    const resolve = whenReadyResolvers[whenReadyResolvers.length - 1];
    if (!resolve) throw new Error('app.whenReady was not called');
    resolve();
    await flush();

    expect(mockLoadLoginShellEnv).toHaveBeenCalledTimes(1);
    expect(mockMcpConnect).not.toHaveBeenCalled();

    finishEnv();
    await flush();

    expect(mockMcpConnect).toHaveBeenCalledTimes(1);
    expect(mockMcpConnect).toHaveBeenCalledWith(expect.objectContaining({ id: 'srv-1' }));
  });
});

/**
 * The first `safeStorage` read can raise a blocking keychain dialog; the
 * login-shell load has a 5 s timer, so it must start only after that read.
 */
describe('secure storage before the login-shell env', () => {
  it('reads secure storage before it starts loading the login-shell env', async () => {
    vi.clearAllMocks();
    whenReadyResolvers.length = 0;
    vi.resetModules();
    const order: string[] = [];
    mockLoadApiKey.mockImplementationOnce(() => { order.push('secure-storage'); return null; });
    mockLoadLoginShellEnv.mockImplementationOnce(async () => { order.push('login-shell-env'); });

    await import('./main.js');
    const resolve = whenReadyResolvers[whenReadyResolvers.length - 1];
    if (!resolve) throw new Error('app.whenReady was not called');
    resolve();
    await flush();

    expect(order).toEqual(['secure-storage', 'login-shell-env']);
  });
});
