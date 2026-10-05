import { BrowserWindow } from 'electron';

let mainWindowRef: BrowserWindow | null = null;

/** Track the main window so app-level handlers can act on it. */
export function setMainWindow(window: BrowserWindow): void {
  mainWindowRef = window;
}
