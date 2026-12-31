import { defineEvents } from '@lrd-chat/shared/ipc';
import { parseExpression } from '@lrd-chat/shared/secretExpression';
import { MAX_FIRST_CHUNK_TIMEOUT_SECONDS } from '@lrd-chat/shared/constants';
import { safeStorage } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { getDbDir } from '../db/db.js';
import type { EmbeddingsConfig } from '../types.js';
import { isModelDownloaded } from '../embeddings/embeddings.js';
import { DEFAULT_SETTINGS, type AppSettings, type SettingsSnapshot } from './settings.types.js';
import { readSettings, writeSettings } from './settings.data.js';
import { notifier } from '../notify/notify.js';
import { createLogger, registerDebugSettingGetter } from '../logging/logging.js';

const log = createLogger('settings');

// The settings→main re-probe hook (F4.2c): a connection-relevant write
// (endpoint/key/type) invalidates the main process's cached connection state,
// so the channel wrappers fire this listener. The DEFAULT is a no-op (unit
// tests see no re-probe rather than a crash); `main.ts` installs the real one
// once at startup, wiring it to `ai/ai.ts`'s `refreshConnectionState`. The
// dependency is INVERTED the same way as the `notifier` leaf (F4.2b) and the
// `registerDebugSettingGetter` call above — settings never imports `ai/`,
// which is what breaks the old settings↔ai cycle.
let connectionListener: () => void = () => {};

/**
 * Install the real connection-reprobe listener — called exactly once from
 * `main.ts` at startup, before `registerAllHandlers()`, so the very first
 * connection-relevant settings write already triggers a re-probe.
 */
export const onConnectionSettingsChanged = (listener: () => void): void => {
  connectionListener = listener;
};

// Hand the logger a synchronous read of the (future) `debug` setting. The
// dependency is INVERTED (settings owns the setting; the logger never imports
// settings) to avoid an import cycle — this module creates a logger at module
// scope, as does every other module. `AppSettings` has no `debug` field yet,
// so this reads `undefined` (→ off) until the setting ships; no change needed
// here then. The getter is registered at module scope but only INVOKED later
// (at `createLogger`/level-resolution time), so it is safe pre-`whenReady`.
registerDebugSettingGetter(() => {
  try {
    return (getSettings() as AppSettings & { debug?: boolean }).debug === true;
  } catch {
    return false;
  }
});

/**
 * Entry point — the only file outside `settings/` anything may import for
 * settings logic. The main process is the single owner of ALL app settings:
 * everything except `apiKey` lives in `<userData>/settings.json` (via
 * `settings.data.ts` / electron-store); `apiKey` alone stays encrypted at
 * rest (`safeStorage`) in `apikey.enc` — one module-owner, two files, so the
 * encrypted key never needs migrating and `settings.json` holds no secret.
 * Moved here from `ipc/` — this module has real business logic
 * (encryption, file I/O), unlike most other `ipc/` files, which were pure
 * channel-registration wiring.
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
    log.error('Failed to load API key:', error);
    return null;
  }
}

/** Startup keychain touch (see `main.ts`): a no-op in Expression mode, where the encrypted key is never read. */
export const touchSecureStorage = (): void => {
  if (readSettings().apiKeyExpression?.trim()) return;
  loadApiKey();
};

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

/**
 * Whitelist of keys the renderer may write — protects `settings.json` from
 * junk keys (a compromised/stale renderer must not be able to invent new
 * persisted fields). Every `AppSettings` field, INCLUDING `apiKey` (which
 * `updateSettings` routes to `saveApiKey` instead of the file).
 */
const SETTING_KEYS: ReadonlyArray<keyof AppSettings> = [
  'apiEndpoint',
  'systemPrompt',
  'temperature',
  'maxTokens',
  'selectedModel',
  'apiType',
  'contextTokens',
  'firstChunkTimeoutSeconds',
  'exposeAttachmentPaths',
  'reasoningControlEnabled',
  'reasoningEnabled',
  'apiKey',
  'apiKeyExpression',
  'embeddingsProvider',
  'localEmbeddingsModelId',
  'embeddingsModel',
  'embeddingsMatchThreshold',
  'embeddingsMatchMargin',
  'autoClassifyEnabled',
  'mcpEnvBlocklist',
];

const whitelist = (partial: Partial<AppSettings>): Partial<AppSettings> => {
  const out: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    if (partial[key] !== undefined) out[key] = partial[key];
  }
  return out as Partial<AppSettings>;
};

/**
 * Type + range validation for settings writes — the defense-in-depth layer
 * below the whitelist (which drops unknown keys). The GUI validates before
 * sending, but a compromised/stale renderer (or a direct `ipcRenderer.invoke`
 * from an iframe) could bypass it; this is the main process's own check.
 */
const MAX_MAX_TOKENS = 1_000_000;

const isValidHttpUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

const validateSettingsWrite = (partial: Partial<AppSettings>): void => {
  for (const [key, value] of Object.entries(partial)) {
    if (value === undefined) continue;
    switch (key) {
      case 'temperature':
        if (typeof value !== 'number' || value < 0 || value > 2) {
          throw new Error('Invalid temperature: must be a number in [0, 2]');
        }
        break;
      case 'maxTokens':
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_MAX_TOKENS) {
          throw new Error(`Invalid maxTokens: must be an integer in [1, ${MAX_MAX_TOKENS}]`);
        }
        break;
      case 'apiEndpoint':
        if (typeof value !== 'string' || !isValidHttpUrl(value)) {
          throw new Error('Invalid apiEndpoint: must be a valid http(s) URL');
        }
        break;
      case 'contextTokens':
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
          throw new Error('Invalid contextTokens: must be an integer >= 1');
        }
        break;
      case 'firstChunkTimeoutSeconds':
        if (
          typeof value !== 'number' ||
          !Number.isInteger(value) ||
          value < 1 ||
          value > MAX_FIRST_CHUNK_TIMEOUT_SECONDS
        ) {
          throw new Error(
            `Invalid firstChunkTimeoutSeconds: must be an integer in [1, ${MAX_FIRST_CHUNK_TIMEOUT_SECONDS}]`,
          );
        }
        break;
      case 'embeddingsMatchThreshold':
        if (typeof value !== 'number' || value < 0 || value > 1) {
          throw new Error('Invalid embeddingsMatchThreshold: must be a number in [0, 1]');
        }
        break;
      case 'embeddingsMatchMargin':
        if (typeof value !== 'number' || value < 0 || value > 1) {
          throw new Error('Invalid embeddingsMatchMargin: must be a number in [0, 1]');
        }
        break;
      case 'apiType':
        if (value !== 'openai' && value !== 'anthropic') {
          throw new Error('Invalid apiType: must be "openai" or "anthropic"');
        }
        break;
      case 'embeddingsProvider':
        if (value !== 'local' && value !== 'api') {
          throw new Error('Invalid embeddingsProvider: must be "local" or "api"');
        }
        break;
      case 'exposeAttachmentPaths':
      case 'reasoningControlEnabled':
      case 'reasoningEnabled':
      case 'autoClassifyEnabled':
        if (typeof value !== 'boolean') {
          throw new Error(`Invalid ${key}: must be a boolean`);
        }
        break;
      case 'systemPrompt':
      case 'selectedModel':
      case 'localEmbeddingsModelId':
      case 'embeddingsModel':
      case 'mcpEnvBlocklist':
        if (typeof value !== 'string') {
          throw new Error(`Invalid ${key}: must be a string`);
        }
        break;
      case 'apiKey':
        if (typeof value !== 'string') {
          throw new Error('Invalid apiKey: must be a string');
        }
        break;
      case 'apiKeyExpression':
        if (typeof value !== 'string') {
          throw new Error('Invalid apiKeyExpression: must be a string');
        }
        if (value.trim() && 'error' in parseExpression(value)) {
          throw new Error('Invalid apiKeyExpression: must be ${env:NAME} or ${file:/path}');
        }
        break;
    }
  }
};

/**
 * The full settings with the decrypted API key merged in (plaintext, in memory
 * only — encrypted at rest, never in `settings.json`). In Expression mode
 * (`apiKeyExpression` non-empty) the key is NOT decrypted at all, so the OS
 * keychain is never touched; the literal is read again only once the user
 * switches back to Secret mode.
 */
export const getSettings = (): AppSettings => {
  const stored = readSettings();
  return { ...stored, apiKey: stored.apiKeyExpression?.trim() ? undefined : (loadApiKey() ?? undefined) };
};

/**
 * Merges a renderer partial over the stored settings. Known keys only
 * (whitelist); `apiKey`, when present, goes to `saveApiKey()` (may throw if
 * encryption is unavailable); the rest merge over the current state and are
 * written. Returns the fresh full settings.
 */
export const updateSettings = (partial: Partial<AppSettings>): AppSettings => {
  const known = whitelist(partial);
  validateSettingsWrite(known);
  const { apiKey, ...rest } = known;
  if (apiKey !== undefined) saveApiKey(apiKey);
  if (Object.keys(rest).length > 0) writeSettings(rest);
  return getSettings();
};

/** Restores every setting to `DEFAULT_SETTINGS` and clears the stored API key. */
export const resetSettings = (): AppSettings => {
  writeSettings(DEFAULT_SETTINGS);
  saveApiKey(undefined);
  return getSettings();
};

/**
 * Maps `AppSettings` onto the existing `EmbeddingsConfig` shape (different
 * field names: `embeddingsMatchThreshold` → `matchThreshold`,
 * `embeddingsMatchMargin` → `matchMargin`) so `resolveEmbeddings()` and the
 * whole `embeddings/` module need no change — they just get the config from
 * here instead of from per-call IPC parameters.
 */
export const getEmbeddingsConfig = (): EmbeddingsConfig => {
  const s = getSettings();
  return {
    embeddingsProvider: s.embeddingsProvider,
    localEmbeddingsModelId: s.localEmbeddingsModelId,
    embeddingsModel: s.embeddingsModel,
    apiEndpoint: s.apiEndpoint,
    apiKey: s.apiKey,
    apiKeyExpression: s.apiKeyExpression,
    apiType: s.apiType,
    matchThreshold: s.embeddingsMatchThreshold,
    matchMargin: s.embeddingsMatchMargin,
    autoClassifyEnabled: s.autoClassifyEnabled,
  };
};

/**
 * What the renderer receives: the settings plus live state derived here, so
 * the renderer never has to correlate async reads (the model id and whether
 * that model is on disk arrive together) or re-implement readiness rules.
 */
export const toSnapshot = (settings: AppSettings): SettingsSnapshot => {
  const localEmbeddingsModelReady = Boolean(
    settings.localEmbeddingsModelId && isModelDownloaded(settings.localEmbeddingsModelId),
  );
  const embeddingsReady =
    settings.embeddingsProvider === 'api'
      ? settings.apiType === 'openai' && Boolean(settings.embeddingsModel?.trim())
      : localEmbeddingsModelReady;
  return {
    ...settings,
    localEmbeddingsModelReady,
    embeddingsReady,
    autoClassifyActive: settings.autoClassifyEnabled !== false && embeddingsReady,
  };
};

// The three settings that change WHICH backend the app talks to — a write
// to any of them invalidates the main process's cached connection state, so
// the channel wrappers re-probe in the background (the check broadcasts
// `models` when it settles).
const CONNECTION_RELEVANT_KEYS: ReadonlyArray<keyof AppSettings> = ['apiEndpoint', 'apiKey', 'apiKeyExpression', 'apiType'];

const connectionSettingsChanged = (before: AppSettings, after: AppSettings): boolean =>
  CONNECTION_RELEVANT_KEYS.some((key) => before[key] !== after[key]);

// Channel handlers — the `Failed to X` context is each `SETTINGS_EVENTS` entry's `errorContext`
// (applied by `wrapIpc`), so these hold only the work and the post-commit notifications.
const getSettingsChannel = (): SettingsSnapshot => {
  return toSnapshot(getSettings());
};

const updateSettingsChannel = (partial: Partial<AppSettings>): SettingsSnapshot => {
  const before = getSettings();
  const snapshot = toSnapshot(updateSettings(partial));
  // The write is committed (settings.json + apikey.enc) — tell every
  // window its settings copy may be stale.
  notifier.notifyChanged('settings');
  // A connection-relevant change (endpoint/key/type) invalidates the
  // cached connection state — re-probe in the background (the installed
  // listener, wired in `main.ts`, fires `refreshConnectionState`).
  if (connectionSettingsChanged(before, snapshot)) connectionListener();
  return snapshot;
};

const resetSettingsChannel = (): SettingsSnapshot => {
  const before = getSettings();
  const snapshot = toSnapshot(resetSettings());
  notifier.notifyChanged('settings');
  // A reset that moves endpoint/key/type re-probes like any other
  // connection-relevant write.
  if (connectionSettingsChanged(before, snapshot)) connectionListener();
  return snapshot;
};

export const SETTINGS_EVENTS = defineEvents([
  { channel: 'settings:get', handler: getSettingsChannel, errorContext: 'get settings' },
  { channel: 'settings:update', handler: updateSettingsChannel, errorContext: 'update settings' },
  { channel: 'settings:reset', handler: resetSettingsChannel, errorContext: 'reset settings' },
]);
