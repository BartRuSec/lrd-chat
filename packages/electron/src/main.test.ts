import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The app-quit cleanup in `main.ts`'s `before-quit` handler (F2.3):
 * preventDefault once → abort all turns → bounded `disconnectAll` →
 * embeddings worker shutdown → sweep → `closeDb` → `app.quit`.
 * `main.ts` is re-imported fresh per test (`vi.resetModules()`) because the
 * handler's "preventDefault only once" state lives at module level; every
 * mocked dependency is a module-level `vi.fn` so the mock factories re-run
 * against the same fn objects and call-order assertions survive the
 * re-import. `app.whenReady` never resolves, so the startup body (window
 * creation, auto-connects, recovery) must not run under test — only the
 * `before-quit` registration matters here.
 */

const mockAbortAllTurns = vi.fn();
const mockCloseDb = vi.fn();
const mockSweepWorkspace = vi.fn();
const mockSweepStaleWorkspaces = vi.fn();
const mockShutdownEmbeddings = vi.fn();
const mockDisconnectAll = vi.fn(async () => {});
const mockMcpConnect = vi.fn(async () => {});
const mockRefreshConnectionState = vi.fn();
const mockAppOn = vi.fn();
const mockAppQuit = vi.fn();
const mockSetPermissionRequestHandler = vi.fn();
const mockOnHeadersReceived = vi.fn();

// `main.ts` logs through the F3.6 module logger, not `console` — stub it so
// the "the failure is logged" assertions target the logger's `error` call.
const mockLogError = vi.fn();
vi.mock('./logging/logging.js', () => ({
  createLogger: vi.fn(() => ({ error: mockLogError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() })),
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    disableHardwareAcceleration: vi.fn(),
    whenReady: () => new Promise(() => {}),
    on: mockAppOn,
    quit: mockAppQuit,
  },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  shell: { openExternal: vi.fn() },
  session: {
    defaultSession: {
      setPermissionRequestHandler: mockSetPermissionRequestHandler,
      webRequest: { onHeadersReceived: mockOnHeadersReceived },
    },
  },
}));

vi.mock('./ipc/ipc.registry.js', () => ({ registerAllHandlers: vi.fn() }));
vi.mock('./ai/ai.js', () => ({
  refreshConnectionState: mockRefreshConnectionState,
  abortAllTurns: mockAbortAllTurns,
}));
vi.mock('./db/db.js', () => ({ closeDb: mockCloseDb }));
vi.mock('./mcp/mcp.data.js', () => ({ getAllMcpServers: vi.fn(() => []) }));
vi.mock('./messages/messages.js', () => ({ recoverInterruptedGenerations: vi.fn() }));
vi.mock('./mcp/mcp.js', () => ({
  mcpManager: { connect: mockMcpConnect, disconnectAll: mockDisconnectAll },
  sweepWorkspace: mockSweepWorkspace,
  sweepStaleWorkspaces: mockSweepStaleWorkspaces,
}));
vi.mock('./embeddings/embeddings.js', () => ({ shutdown: mockShutdownEmbeddings }));

const { MCP_DISCONNECT_TIMEOUT_MS, getCsp } = await import('./main.js');

type BeforeQuitListener = (event: { preventDefault: ReturnType<typeof vi.fn> }) => void;

const getBeforeQuitHandler = (): BeforeQuitListener => {
  const registration = mockAppOn.mock.calls.find((call: unknown[]) => call[0] === 'before-quit');
  if (!registration) throw new Error('before-quit handler not registered');
  return registration[1] as BeforeQuitListener;
};

/** One macrotask tick — every step of the cleanup chain resolves on microtasks. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('before-quit cleanup (F2.3)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    // `clearAllMocks` keeps implementations — restore the defaults explicitly.
    mockDisconnectAll.mockResolvedValue(undefined);
    mockShutdownEmbeddings.mockImplementation(() => {});
    vi.resetModules();
    // `main.ts` registers its listeners during import.
    await import('./main.js');
  });

  it('prevents the default quit, then runs the cleanup in order: abort turns → disconnectAll → worker shutdown → sweep → closeDb → quit', async () => {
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
    // `main.ts` registers the security handlers during import.
    await import('./main.js');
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