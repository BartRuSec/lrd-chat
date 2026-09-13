import { ipcMain, safeStorage } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { DB_DIR } from '../db/db.js';

const API_KEY_FILE = path.join(DB_DIR, 'apikey.enc');

function encryptionAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

export function loadApiKey(): string | null {
  try {
    if (!fs.existsSync(API_KEY_FILE)) return null;
    if (!encryptionAvailable()) return null;
    return safeStorage.decryptString(fs.readFileSync(API_KEY_FILE));
  } catch (error) {
    console.error('Failed to load API key:', error);
    return null;
  }
}

export function saveApiKey(apiKey: string): void {
  if (!apiKey) {
    if (fs.existsSync(API_KEY_FILE)) fs.unlinkSync(API_KEY_FILE);
    return;
  }
  if (!encryptionAvailable()) {
    throw new Error('System encryption is not available — the API key will stay in memory only');
  }
  if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });
  fs.writeFileSync(API_KEY_FILE, safeStorage.encryptString(apiKey) as unknown as Uint8Array, { mode: 0o600 });
}

export function registerSettingsHandlers(): void {
  ipcMain.handle('settings:loadApiKey', (): string | null => loadApiKey());
  ipcMain.handle('settings:saveApiKey', (_event, apiKey: string): void => saveApiKey(apiKey ?? ''));
}
