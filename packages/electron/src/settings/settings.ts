import { safeStorage } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { getDbDir } from '../db/db.js';

/**
 * Entry point — the only file outside `settings/` anything may import for settings logic. Owns
 * the one piece of app settings that needs more than a renderer-local store: the API key, which
 * must be encrypted at rest (`safeStorage`) rather than kept in `localStorage`/plain JSON. Moved
 * here from `ipc/` — this module has real business logic (encryption, file I/O),
 * unlike most other `ipc/` files, which were pure channel-registration wiring.
 */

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

export function saveApiKey(apiKey: string | undefined): void {
  const key = apiKey ?? '';
  const apiKeyFile = getApiKeyFile();
  if (!key) {
    if (fs.existsSync(apiKeyFile)) fs.unlinkSync(apiKeyFile);
    return;
  }
  if (!encryptionAvailable()) {
    throw new Error('System encryption is not available — the API key will stay in memory only');
  }
  const dbDir = getDbDir();
  if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });
  fs.writeFileSync(apiKeyFile, safeStorage.encryptString(key) as unknown as Uint8Array, { mode: 0o600 });
}

export const SETTINGS_EVENTS = [
  { channel: 'settings:loadApiKey', handler: loadApiKey },
  { channel: 'settings:saveApiKey', handler: saveApiKey },
] as const;
