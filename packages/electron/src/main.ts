import { app, BrowserWindow, ipcMain, session, shell } from 'electron';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

import { registerAllHandlers } from './ipc/ipc.registry.js';
import { createBrowserWindowNotifier, registerConcreteNotifier } from './notify/notify.js';
import { refreshConnectionState } from './ai/ai.js';
import { settleAllTurns } from './turns/turns.js';
import { touchSecureStorage, onConnectionSettingsChanged } from './settings/settings.js';
import { closeDb } from './db/db.js';
import { getAllMcpServers } from './mcp/mcp.data.js';
import { recoverInterruptedGenerations } from './messages/messages.js';
import { mcpManager, sweepWorkspace, sweepStaleWorkspaces } from './mcp/mcp.js';
import { shutdown as shutdownEmbeddingsWorker } from './embeddings/embeddings.js';
import { createLogger, flushLoggers } from './logging/logging.js';
import { installAppMenu } from './menu/menu.js';
import { loadLoginShellEnv } from './shellenv/shellenv.js';

const log = createLogger('main');

/**
 * Crash handlers (F3.6b) — installed once at module load, before
 * `app.whenReady()`, so they are in place for the whole life of the process.
 *
 * Every report goes through the module logger, so redaction applies to crash
 * payloads too (an error whose message or stack embeds an API key never
 * reaches the log file). A fatal error exits the process ONLY after the
 * logger's async file transport has been flushed — otherwise the very lines
 * that explain the crash would still sit in the stream buffer and die with
 * the process. The flush is bounded (see `LOG_FLUSH_TIMEOUT_MS`): a wedged
 * transport must not hold the app hostage, the same rule as the MCP
 * disconnect bound in the quit cleanup.
 */

/** How long quit / fatal exit wait for the logger flush before proceeding. */
export const LOG_FLUSH_TIMEOUT_MS = 3000;

/**
 * Awaits `flushLoggers` bounded by `LOG_FLUSH_TIMEOUT_MS` — always resolves:
 * the flush drains the logger's async file transport, and a wedged transport
 * must never block quit or fatal exit.
 */
const flushLoggersBounded = async (): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, LOG_FLUSH_TIMEOUT_MS);
  });
  try {
    await Promise.race([flushLoggers(), bound]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** The fatal-error exit path: flush the logger first, then exit. */
const exitAfterFlush = (code: number): void => {
  void (async () => {
    await flushLoggersBounded();
    process.exit(code);
  })();
};

const installCrashHandlers = (): void => {
  process.on('uncaughtException', (error) => {
    log.error('Fatal uncaught exception — exiting:', error);
    exitAfterFlush(1);
  });
  process.on('unhandledRejection', (reason) => {
    log.error('Fatal unhandled promise rejection — exiting:', reason);
    exitAfterFlush(1);
  });
  // A renderer process disappeared (any window — this app has one, re-created
  // on `activate`). The window is broken; reason + exit code say whether it
  // crashed, was OOM-killed, or failed to launch. (The app-level listener
  // also receives the window's webContents — unused here, one window only.)
  app.on('render-process-gone', (_event, _webContents, details) => {
    log.error('Renderer process gone:', { reason: details.reason, exitCode: details.exitCode });
  });
  // A non-renderer child process disappeared. The embeddings worker is this
  // app's own `utilityProcess` child — it lands here (expected when the quit
  // cleanup hard-kills it, noteworthy otherwise).
  app.on('child-process-gone', (_event, details) => {
    log.warn('Child process gone:', { type: details.type, reason: details.reason, exitCode: details.exitCode });
  });
};

const iconPath = (name: string): string =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'icons', name)
    : path.join(__dirname, '..', '..', 'packages', 'electron', 'assets', 'icons', name);

const VITE_DEV_SERVER_URL = 'http://localhost:5173';

const EXTERNAL_URL = /^https?:\/\//i;

/**
 * The app's Content-Security-Policy, per load path. It is injected as a
 * response header by the main process (see `installAppSecurity` below) —
 * deliberately NOT a static `<meta>` tag in `packages/gui/index.html`: a
 * meta tag would have to serve both load paths with one policy, and the two
 * paths need different ones. The branch is on `app.isPackaged`, the same dev
 * flag main.ts already uses for its other dev-vs-packaged behaviour (loadURL
 * vs loadFile, DevTools, the will-navigate allowlist).
 */
const PACKAGED_CSP = [
  "default-src 'self'",
  // No 'unsafe-eval', no script 'unsafe-inline' — the renderer only ever
  // runs the files bundled next to it.
  "script-src 'self'",
  // The one packaged relaxation: MUI/emotion inject <style> tags from JS,
  // and Shiki/react-markdown render model output with inline style="" attrs.
  "style-src 'self' 'unsafe-inline'",
  // data: = attachment previews; blob: = drag-and-drop object URLs.
  "img-src 'self' data: blob:",
  // @fontsource (Inter, JetBrains Mono) ships with the bundle — no CDN.
  "font-src 'self'",
  // The renderer never talks to the AI backend directly — those calls go
  // through IPC to the main process.
  "connect-src 'self'",
].join('; ');

const DEV_CSP = [
  "default-src 'self'",
  // Vite dev server: @vitejs/plugin-react injects an inline <script>
  // preamble, and dev transforms/HMR rely on eval.
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  // The HMR websocket — the ws: scheme is not covered by 'self'.
  "connect-src 'self' ws://localhost:5173",
].join('; ');

/** The CSP for a given load path — exported for the unit tests. */
export const getCsp = (isPackaged: boolean): string => (isPackaged ? PACKAGED_CSP : DEV_CSP);

/**
 * App-level security hardening (F3.2) — installed once when the app is ready
 * (`session.defaultSession` throws earlier), before the first window exists,
 * on the single session every window uses:
 *
 * - Every permission request is denied. Electron 43 routes geolocation
 *   through the unified permission handler ('geolocation' is one of its
 *   permission values), so this also covers the location permission — there
 *   is no separate geolocation handler to install.
 * - The environment-appropriate CSP is injected into response headers.
 *   `webRequest.onHeadersReceived` fires for the Vite dev-server responses
 *   AND for the packaged `loadFile` (file://) responses, which is what lets
 *   this one code path apply the two different policies.
 */
const installAppSecurity = (): void => {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [getCsp(app.isPackaged)],
      },
    });
  });
};

let mainWindow: BrowserWindow | null = null;

/** Set once a quit is under way (`before-quit`) — from then on closing a window really closes it. */
let quitting = false;

function getGuiURL(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'gui', 'dist', 'index.html');
  }
  return VITE_DEV_SERVER_URL;
}

function getPreloadPath(): string {
  return path.join(__dirname, '..', 'preload', 'preload.js');
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1000,
    height: 700,
    show: false,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Packaged builds must not expose DevTools at all — this disables the
      // default menu item, its keyboard shortcut, and "Inspect Element".
      devTools: !app.isPackaged,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (EXTERNAL_URL.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    const allowed = app.isPackaged
      ? url.startsWith('file://')
      : url.startsWith(VITE_DEV_SERVER_URL);
    if (!allowed) {
      event.preventDefault();
      if (EXTERNAL_URL.test(url)) {
        void shell.openExternal(url);
      }
    }
  });

  if (app.isPackaged) {
    win.loadFile(getGuiURL());
  } else {
    // DevTools stay closed on startup — open them with the default Electron
    // shortcut (Cmd+Alt+I on macOS, Ctrl+Shift+I elsewhere) when needed.
    win.loadURL(VITE_DEV_SERVER_URL);
  }

  // `did-fail-load` is a `webContents` event — BrowserWindow does not
  // re-declare it in the Electron typings (which is what the old
  // `(win as any)` cast worked around). `validatedURL` is the URL that
  // actually failed: the dev-server URL in dev, the bundled `index.html`'s
  // `file://` URL when packaged — so the log is right on both load paths.
  win.webContents.on('did-fail-load', (_event, _errorCode, errorDescription, validatedURL) => {
    log.error('Failed to load:', { url: validatedURL, errorDescription });
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  // macOS convention: the close button HIDES the window and a Dock click shows
  // the same one again (`activate`), instead of destroying the renderer and
  // rebuilding it from scratch — so the live turn, scroll position, composer
  // draft and open dialogs all survive a close. A real quit (Cmd-Q, update
  // relaunch) sets `quitting` first and closes normally; Windows/Linux keep
  // quit-on-close (`window-all-closed`).
  win.on('close', (event) => {
    if (process.platform !== 'darwin' || quitting) return;
    event.preventDefault();
    // A full-screen window must leave full-screen BEFORE hiding, or its
    // Space is left behind as a black screen.
    if (win.isFullScreen()) {
      win.once('leave-full-screen', () => win.hide());
      win.setFullScreen(false);
    } else {
      win.hide();
    }
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  return win;
}

// Suppress EGL/GPU errors on macOS (must be called before app.whenReady)
app.disableHardwareAcceleration();

installCrashHandlers();

app.whenReady().then(() => {
  // Touch secure storage FIRST (only when the key is a stored secret — in Expression mode the keychain is never used). On macOS the first `safeStorage` read can
  // raise a keychain access dialog (always after the app's code signature
  // changed) and blocks the main process until it is answered. Anything
  // time-bounded must start after that, or its timer burns while the dialog
  // is open: the login-shell load below hit its 5 s limit that way, and MCP
  // stdio servers were then spawned without the user's PATH.
  touchSecureStorage();

  // Pull the user's login-shell environment (PATH, JAVA_HOME, …) into
  // `process.env` — a Dock/Finder-launched app starts with a minimal one.
  // Only the MCP auto-connect below waits for it, so the window never does.
  // Never rejects.
  const loginShellEnvReady = loadLoginShellEnv();

  // `session.defaultSession` is unavailable before ready — and this must be in
  // place before the first window issues its first request.
  installAppSecurity();
  installAppMenu();

  // Clear attachment copies a crashed run left behind. Age-gated, so a second
  // instance running right now keeps its own files.
  sweepStaleWorkspaces();

  // Override the macOS dock icon only in dev — the packaged app already ships
  // with the correct icon set at install time. An .icns path fails to load in
  // this Electron version, so use a transparent 512px PNG.
  // app.dock is macOS-only and may be undefined on other platforms.
  if (!app.isPackaged && process.platform === 'darwin') {
    app.dock?.setIcon(iconPath('icon-transparent.png'));
  }

  // Install the concrete `data:changed` notifier (the `notifier` singleton
  // is a no-op by default) — before the first window exists and before any
  // write can commit, so every broadcast from here on reaches a real
  // implementation.
  registerConcreteNotifier(createBrowserWindowNotifier());

  // The settings→main re-probe hook (F4.2c): a connection-relevant settings
  // write (endpoint/key/type) re-probes the cached connection state via THIS
  // wiring, not via a settings→ai import — the hook is the settings side of
  // the old settings↔ai cycle, now broken (see `settings/settings.ts`).
  onConnectionSettingsChanged(() => refreshConnectionState());

  registerAllHandlers();

  // First connection probe — fire-and-forget (an unreachable backend must
  // not block startup; the state is visible in the model selector, whose
  // refresh button re-probes on demand). It broadcasts `models` when it
  // settles, so every window's copy lands with it.
  void refreshConnectionState();

  // Auto-connect enabled MCP servers — fire-and-forget (a failing server
  // must not block startup; its status is visible in the settings UI). Waits
  // for the login-shell env so stdio servers are spawned with the real PATH.
  void loginShellEnvReady.then(() => {
    for (const server of getAllMcpServers()) {
      if (server.enabled) {
        mcpManager.connect(server).catch((error: unknown) => {
          log.error('Failed to auto-connect MCP server:', error);
        });
      }
    }
  });

  setupIPCBridge();

  // Startup recovery — mark sessions the previous run left mid-generation
  // (last message a `user` row) with a system marker. Local SQLite: fast and
  // synchronous, and it must run BEFORE the first window so that window's
  // first history read already sees the marker. A failure must not block
  // startup (per-session isolation lives inside the function).
  try {
    recoverInterruptedGenerations();
  } catch (error) {
    log.error('Failed to recover interrupted generations:', error);
  }

  mainWindow = createWindow();

  app.on('activate', () => {
    const [existing] = BrowserWindow.getAllWindows();
    if (!existing) {
      mainWindow = createWindow();
      return;
    }
    // The window was only hidden by the close button — bring the same one back.
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

/**
 * How long quit waits for `mcpManager.disconnectAll` before giving up and
 * proceeding anyway — a wedged stdio child must not hold the app hostage
 * (Electron reaps orphaned children when the process exits either way).
 */
export const MCP_DISCONNECT_TIMEOUT_MS = 5000;

/**
 * Awaits `disconnectAll` bounded by `MCP_DISCONNECT_TIMEOUT_MS` — resolves
 * `true` if every server disconnected in time, `false` if the bound fired
 * first. A rejection is logged, never propagated: a failing server must not
 * block quit.
 */
const disconnectAllWithTimeout = async (): Promise<boolean> => {
  let disconnected = false;
  const finished = mcpManager
    .disconnectAll()
    .then(() => {
      disconnected = true;
    })
    .catch((error: unknown) => {
      log.error('Failed to disconnect MCP servers:', error);
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, MCP_DISCONNECT_TIMEOUT_MS);
  });
  await Promise.race([finished, bound]);
  if (timer) clearTimeout(timer);
  return disconnected;
};

/** How long quit waits for aborted turns to persist their partial answers. */
export const TURN_SETTLE_TIMEOUT_MS = 3000;

const settleAllTurnsWithTimeout = async (): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      log.error(`Turns did not settle within ${TURN_SETTLE_TIMEOUT_MS}ms — proceeding with quit`);
      resolve();
    }, TURN_SETTLE_TIMEOUT_MS);
  });
  await Promise.race([settleAllTurns(), bound]);
  if (timer) clearTimeout(timer);
};

app.on('before-quit', (event) => {
  // `preventDefault` fires ONCE: while cleanup is in flight, Electron
  // re-fires `before-quit` on every further quit attempt (a second Cmd-Q, or
  // the `app.quit()` below) — those must pass through, not re-run cleanup.
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  void (async () => {
    try {
      // 1. Stop every in-flight generation and let each persist its partial
      //    answer + stop marker — bounded, and strictly before `closeDb()`,
      //    so nothing writes to the DB while teardown runs.
      await settleAllTurnsWithTimeout();
      // 2. Kill stdio server child processes and close transports — bounded,
      //    so a wedged child cannot hold quit hostage.
      if (!(await disconnectAllWithTimeout())) {
        log.error(`MCP disconnectAll did not finish within ${MCP_DISCONNECT_TIMEOUT_MS}ms — proceeding with quit`);
      }
      // 3. Reap the lazily-forked embeddings worker (hard kill — the worker
      //    protocol has no graceful shutdown message).
      shutdownEmbeddingsWorker();
    } catch (error) {
      // A cleanup failure is logged but must never block exit — the process
      // teardown itself reaps whatever we could not.
      log.error('Quit cleanup failed:', error);
    } finally {
      // 4. Final filesystem/DB cleanup.
      sweepWorkspace();
      closeDb();
      // 5. Flush the logger's async file transport (every module-scope logger
      //    has its own) before the process goes — a line still in a buffer
      //    would be lost with it. Bounded: a wedged transport must not hold
      //    quit hostage (same rule as the MCP disconnect above).
      await flushLoggersBounded();
      // 6. Let the quit actually proceed (the re-fired `before-quit` sees
      //    `quitting` and passes through).
      app.quit();
    }
  })();
});

function setupIPCBridge(): void {
  ipcMain.on('renderer-ready', () => {
    // Renderer process is ready
  });
}

export { mainWindow };
