import { ipcMain, safeStorage } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { getDbDir } from '../db/db.js';

// Lazy — `getDbDir()` calls `app.getPath('userData')`, and this module is
// imported at the top of main.ts, before `app.whenReady()`.
function getApiKeyFile(): string {
  return path.join(getDbDir(), 'apikey.enc');
}

function encryptionAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

export function loadApiKey(): string | null {
  try {
    const apiKeyFile = getApiKeyFile();
    if (!fs.existsSync(apiKeyFile)) return null;
    if (!encryptionAvailable()) return null;
    return safeStorage.decryptString(fs.readFileSync(apiKeyFile));
  } catch (error) {
    console.error('Failed to load API key:', error);
    return null;
  }
}

export function saveApiKey(apiKey: string): void {
  const apiKeyFile = getApiKeyFile();
  if (!apiKey) {
    if (fs.existsSync(apiKeyFile)) fs.unlinkSync(apiKeyFile);
    return;
  }
  if (!encryptionAvailable()) {
    throw new Error('System encryption is not available — the API key will stay in memory only');
  }
  const dbDir = getDbDir();
  if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });
  fs.writeFileSync(apiKeyFile, safeStorage.encryptString(apiKey) as unknown as Uint8Array, { mode: 0o600 });
}

export function registerSettingsHandlers(): void {
  ipcMain.handle('settings:loadApiKey', (): string | null => loadApiKey());
  ipcMain.handle('settings:saveApiKey', (_event, apiKey: string): void => saveApiKey(apiKey ?? ''));
}
