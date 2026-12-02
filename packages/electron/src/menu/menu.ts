import { app, dialog, Menu, shell } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { createLogger, resolveLogDir } from '../logging/logging.js';

const log = createLogger('menu');

const LOG_FILE = /^lrd-chat-.*\.log$/;

const showError = (message: string): void => {
  log.error(message);
  dialog.showErrorBox('Logs', message);
};

/** Newest uncompressed `lrd-chat-*.log` in `dir`, or `null` when there is none. */
const findLatestLogFile = (dir: string): string | null => {
  try {
    let latest: { file: string; mtime: number } | null = null;
    for (const name of fs.readdirSync(dir)) {
      if (!LOG_FILE.test(name)) continue;
      const file = path.join(dir, name);
      const mtime = fs.statSync(file).mtimeMs;
      if (!latest || mtime > latest.mtime) latest = { file, mtime };
    }
    return latest?.file ?? null;
  } catch {
    return null;
  }
};

export const openLogsFolder = async (): Promise<void> => {
  const dir = resolveLogDir();
  if (!dir) return showError('The log directory is not available.');
  // `shell.openPath` resolves to an error string instead of rejecting.
  const error = await shell.openPath(dir);
  if (error) showError(`Failed to open the log directory: ${error}`);
};

export const showLatestLogFile = async (): Promise<void> => {
  const dir = resolveLogDir();
  if (!dir) return showError('The log directory is not available.');
  const latest = findLatestLogFile(dir);
  if (latest) shell.showItemInFolder(latest);
  else await openLogsFolder();
};

export const buildMenuTemplate = (): MenuItemConstructorOptions[] => {
  const isMac = process.platform === 'darwin';

  const fileMenu: MenuItemConstructorOptions = {
    label: 'File',
    submenu: [
      { label: 'Open Logs Folder', click: () => void openLogsFolder() },
      { label: 'Show Latest Log File', click: () => void showLatestLogFile() },
      { type: 'separator' },
      isMac ? { role: 'close' } : { role: 'quit' },
    ],
  };

  const viewMenu: MenuItemConstructorOptions = {
    label: 'View',
    submenu: [
      // Packaged builds have `devTools: false`, so reload/devtools are dev-only.
      ...(app.isPackaged
        ? []
        : ([
            { role: 'reload' },
            { role: 'forceReload' },
            { role: 'toggleDevTools' },
            { type: 'separator' },
          ] as MenuItemConstructorOptions[])),
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ],
  };

  // macOS already has "About" in the app menu; elsewhere it lives under Help.
  const helpMenu: MenuItemConstructorOptions = {
    role: 'help',
    submenu: [{ role: 'about' }],
  };

  return [
    ...(isMac ? ([{ role: 'appMenu' }] as MenuItemConstructorOptions[]) : []),
    fileMenu,
    { role: 'editMenu' },
    viewMenu,
    { role: 'windowMenu' },
    ...(isMac ? [] : [helpMenu]),
  ];
};

export const installAppMenu = (): void => {
  // Without this the dev About panel shows Electron's version, not the app's.
  app.setAboutPanelOptions({
    applicationName: app.getName(),
    applicationVersion: app.getVersion(),
    version: '',
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate()));
};
