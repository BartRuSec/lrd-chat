import { safeStorage } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { getDbDir } from '../db/db.js';
import type { EmbeddingsConfig } from '../types.js';
import { isModelDownloaded } from '../embeddings/embeddings.js';
import { DEFAULT_SETTINGS, type AppSettings, type SettingsSnapshot } from './settings.types.js';
import { readSettings, writeSettings } from './settings.data.js';
import { notifyChanged } from '../ipc/ipc.notify.js';
import { refreshConnectionState } from '../ai/ai.js';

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
  'exposeAttachmentPaths',
  'reasoningControlEnabled',
  'reasoningEnabled',
  'apiKey',
  'embeddingsProvider',
  'localEmbeddingsModelId',
  'embeddingsModel',
  'embeddingsMatchThreshold',
  'embeddingsMatchMargin',
  'autoClassifyEnabled',
];

const whitelist = (partial: Partial<AppSettings>): Partial<AppSettings> => {
  const out: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    if (partial[key] !== undefined) out[key] = partial[key];
  }
  return out as Partial<AppSettings>;
};

/** The full settings with the decrypted API key merged in (plaintext, in memory only — same guarantee as before: encrypted at rest, never in `settings.json`). */
export const getSettings = (): AppSettings => ({
  ...readSettings(),
  apiKey: loadApiKey() ?? undefined,
});

/**
 * Merges a renderer partial over the stored settings. Known keys only
 * (whitelist); `apiKey`, when present, goes to `saveApiKey()` (may throw if
 * encryption is unavailable); the rest merge over the current state and are
 * written. Returns the fresh full settings.
 */
export const updateSettings = (partial: Partial<AppSettings>): AppSettings => {
  const known = whitelist(partial);
  const { apiKey, ...rest } = known;
  if (apiKey !== undefined) saveApiKey(apiKey);
  if (Object.keys(rest).length > 0) writeSettings(rest);
  return getSettings();
};

/** Restores every setting to `DEFAULT_SETTINGS` and clears the stored API key (mirrors the old GUI `resetSettings()`). */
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
const CONNECTION_RELEVANT_KEYS: ReadonlyArray<keyof AppSettings> = ['apiEndpoint', 'apiKey', 'apiType'];

const connectionSettingsChanged = (before: AppSettings, after: AppSettings): boolean =>
  CONNECTION_RELEVANT_KEYS.some((key) => before[key] !== after[key]);

// Channel wrappers — the exact `Failed to X: ${error}` context the IPC layer
// used to add (see `sessions/sessions.ts`'s `*Channel` functions).
const getSettingsChannel = (): SettingsSnapshot => {
  try {
    return toSnapshot(getSettings());
  } catch (error) {
    throw new Error(`Failed to get settings: ${error}`);
  }
};

const updateSettingsChannel = (partial: Partial<AppSettings>): SettingsSnapshot => {
  try {
    const before = getSettings();
    const snapshot = toSnapshot(updateSettings(partial));
    // The write is committed (settings.json + apikey.enc) — tell every
    // window its settings copy may be stale.
    notifyChanged('settings');
    // A connection-relevant change (endpoint/key/type) invalidates the
    // cached connection state — re-probe in the background.
    if (connectionSettingsChanged(before, snapshot)) void refreshConnectionState();
    return snapshot;
  } catch (error) {
    throw new Error(`Failed to update settings: ${error}`);
  }
};

const resetSettingsChannel = (): SettingsSnapshot => {
  try {
    const before = getSettings();
    const snapshot = toSnapshot(resetSettings());
    notifyChanged('settings');
    // A reset that moves endpoint/key/type re-probes like any other
    // connection-relevant write.
    if (connectionSettingsChanged(before, snapshot)) void refreshConnectionState();
    return snapshot;
  } catch (error) {
    throw new Error(`Failed to reset settings: ${error}`);
  }
};

export const SETTINGS_EVENTS = [
  { channel: 'settings:get', handler: getSettingsChannel },
  { channel: 'settings:update', handler: updateSettingsChannel },
  { channel: 'settings:reset', handler: resetSettingsChannel },
] as const;
