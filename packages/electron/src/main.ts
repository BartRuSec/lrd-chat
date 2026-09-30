import { app, BrowserWindow, ipcMain, shell } from 'electron';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

import { registerSessionHandlers } from './ipc/sessions.js';
import { registerCategoryHandlers } from './ipc/categories.js';
import { registerLocalEmbeddingsHandlers } from './ipc/localEmbeddings.js';
import { registerMessageHandlers } from './ipc/messages.js';
import { registerAIHandlers } from './ipc/ai.js';
import { registerFileHandlers } from './ipc/files.js';
import { registerSettingsHandlers } from './ipc/settings.js';
import { setMainWindow } from './ipc/app.js';
import { closeDb, getAllMcpServers } from './db/db.js';
import { registerMcpHandlers } from './ipc/mcp.js';
import { mcpManager } from './mcp/manager.js';
import { sweepWorkspace, sweepStaleWorkspaces } from './mcp/workspace.js';

const iconPath = (name: string): string =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'icons', name)
    : path.join(__dirname, '..', '..', 'packages', 'electron', 'assets', 'icons', name);

const VITE_DEV_SERVER_URL = 'http://localhost:5173';

const EXTERNAL_URL = /^https?:\/\//i;

let mainWindow: BrowserWindow | null = null;
// Guard against re-entrant quit (X -> close -> app.quit() -> ...).
let isQuitting = false;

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

  setMainWindow(win);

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

  // Quit on window close (all platforms). On macOS the default X close
  // would hide the window to the Dock; app.quit() overrides that.
  win.on('close', () => {
    if (!isQuitting) app.quit();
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

  registerSessionHandlers();
  registerCategoryHandlers();
  registerLocalEmbeddingsHandlers();
  registerMessageHandlers();
  registerAIHandlers();
  registerFileHandlers();
  registerSettingsHandlers();
  registerMcpHandlers();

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

  mainWindow = createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  isQuitting = true;
  // Best effort — kill stdio server child processes and close transports.
  mcpManager.disconnectAll().catch((error: unknown) => {
    console.error('Failed to disconnect MCP servers:', error);
  });
  sweepWorkspace();
  closeDb();
});

function setupIPCBridge(): void {
  ipcMain.on('renderer-ready', () => {
    // Renderer process is ready
  });
}

export { mainWindow };
