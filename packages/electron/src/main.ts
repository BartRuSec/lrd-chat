import { app, BrowserWindow, ipcMain, shell } from 'electron';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

import { registerAllHandlers } from './ipc/ipc.registry.js';
import { abortAllTurns, refreshConnectionState } from './ai/ai.js';
import { closeDb } from './db/db.js';
import { getAllMcpServers } from './mcp/mcp.data.js';
import { recoverInterruptedGenerations } from './messages/messages.js';
import { mcpManager, sweepWorkspace, sweepStaleWorkspaces } from './mcp/mcp.js';
import { shutdown as shutdownEmbeddingsWorker } from './embeddings/embeddings.js';

const iconPath = (name: string): string =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'icons', name)
    : path.join(__dirname, '..', '..', 'packages', 'electron', 'assets', 'icons', name);

const VITE_DEV_SERVER_URL = 'http://localhost:5173';

const EXTERNAL_URL = /^https?:\/\//i;

let mainWindow: BrowserWindow | null = null;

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
      sandbox: false,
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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (win as any).on('did-fail-load', () => {
    console.log('Failed to load:', VITE_DEV_SERVER_URL);
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  return win;
}

// Suppress EGL/GPU errors on macOS (must be called before app.whenReady)
app.disableHardwareAcceleration();

app.whenReady().then(() => {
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

  registerAllHandlers();

  // First connection probe — fire-and-forget (an unreachable backend must
  // not block startup; the state is visible in the model selector, whose
  // refresh button re-probes on demand). It broadcasts `models` when it
  // settles, so every window's copy lands with it.
  void refreshConnectionState();

  // Auto-connect enabled MCP servers — fire-and-forget (a failing server
  // must not block startup; its status is visible in the settings UI).
  for (const server of getAllMcpServers()) {
    if (server.enabled) {
      mcpManager.connect(server).catch((error: unknown) => {
        console.error('Failed to auto-connect MCP server:', error);
      });
    }
  }

  setupIPCBridge();

  // Startup recovery — mark sessions the previous run left mid-generation
  // (last message a `user` row) with a system marker. Local SQLite: fast and
  // synchronous, and it must run BEFORE the first window so that window's
  // first history read already sees the marker. A failure must not block
  // startup (per-session isolation lives inside the function).
  try {
    recoverInterruptedGenerations();
  } catch (error) {
    console.error('Failed to recover interrupted generations:', error);
  }

  mainWindow = createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow();
    }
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
      console.error('Failed to disconnect MCP servers:', error);
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, MCP_DISCONNECT_TIMEOUT_MS);
  });
  await Promise.race([finished, bound]);
  if (timer) clearTimeout(timer);
  return disconnected;
};

let quitting = false;

app.on('before-quit', (event) => {
  // `preventDefault` fires ONCE: while cleanup is in flight, Electron
  // re-fires `before-quit` on every further quit attempt (a second Cmd-Q, or
  // the `app.quit()` below) — those must pass through, not re-run cleanup.
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  void (async () => {
    try {
      // 1. Stop every in-flight generation — an aborted turn stops pushing
      //    IPC events and writing to the DB while teardown runs.
      abortAllTurns();
      // 2. Kill stdio server child processes and close transports — bounded,
      //    so a wedged child cannot hold quit hostage.
      if (!(await disconnectAllWithTimeout())) {
        console.error(`MCP disconnectAll did not finish within ${MCP_DISCONNECT_TIMEOUT_MS}ms — proceeding with quit`);
      }
      // 3. Reap the lazily-forked embeddings worker (hard kill — the worker
      //    protocol has no graceful shutdown message).
      shutdownEmbeddingsWorker();
    } catch (error) {
      // A cleanup failure is logged but must never block exit — the process
      // teardown itself reaps whatever we could not.
      console.error('Quit cleanup failed:', error);
    } finally {
      // 4. Final filesystem/DB cleanup, then let the quit actually proceed
      //    (the re-fired `before-quit` sees `quitting` and passes through).
      sweepWorkspace();
      closeDb();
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
