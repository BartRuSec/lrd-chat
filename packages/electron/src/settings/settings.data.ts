import Store from 'electron-store';
import { DEFAULT_SETTINGS, type AppSettings } from './settings.types.js';

let store: Store<AppSettings> | undefined;

/**
 * Lazy singleton — `Store`'s constructor resolves the file path
 * (`app.getPath('userData')`) immediately, and this module is imported at the
 * top of `main.ts`, before `app.whenReady()`. Same lazy pattern as
 * `settings.ts`'s `getApiKeyFile()` (through `db/db.ts`'s `getDbDir()`).
 *
 * `name: 'settings'` → `<userData>/settings.json`. Atomic writes and
 * merging with `defaults` come from electron-store itself — nothing to
 * hand-roll. The file never contains `apiKey`, so no `mode: 0o600` rigour
 * is needed (unlike `apikey.enc`).
 */
export const getStore = (): Store<AppSettings> => {
  store ??= new Store<AppSettings>({ name: 'settings', defaults: DEFAULT_SETTINGS });
  return store;
};

/** The full current settings — electron-store merges any field missing on disk (e.g. added in a newer version) with `defaults`. */
export const readSettings = (): AppSettings => getStore().store;

/** Merges `data` over the current settings and writes atomically. */
export const writeSettings = (data: Partial<AppSettings>): void => {
  getStore().set(data);
};
