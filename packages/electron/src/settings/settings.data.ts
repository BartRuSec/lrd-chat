import Store from 'electron-store';
import { DEFAULT_SETTINGS, type AppSettings } from './settings.types.js';
import type { McpServer } from '../types.js';

/** The store's full on-disk shape — `AppSettings` plus the `mcpServers` field owned by `mcp/`. */
type SettingsStoreShape = AppSettings & { mcpServers?: McpServer[] };

let store: Store<SettingsStoreShape> | undefined;

/**
 * Lazy singleton — `Store`'s constructor resolves the file path
 * (`app.getPath('userData')`) immediately, and this module is imported at the
 * top of `main.ts`, before `app.whenReady()`. Same lazy pattern as
 * `settings.ts`'s `getApiKeyFile()` (through `db/db.ts`'s `getDbDir()`).
 *
 * `name: 'settings'` → `<userData>/settings.json`. Atomic writes and
 * merging with `defaults` come from electron-store itself — nothing to
 * hand-roll. The file holds no app-level API key (that lives in `apikey.enc`),
 * but `mcpServers` entries may carry their own plaintext per-server `apiKey`.
 *
 * Private to this file on purpose: the file also carries one field owned by
 * ANOTHER module — `mcpServers` (MCP server config; owned by `mcp/`, see
 * `mcp/AGENTS.md`). It is deliberately NOT part of `AppSettings`/
 * `DEFAULT_SETTINGS`, so `settings:get`/`settings:update`/`settings:reset`
 * never see or clobber it. Other modules reach it only through the two
 * named accessors below — a future non-AppSettings field gets its own
 * explicit, named accessor here, not a raw store export.
 */
const getStore = (): Store<SettingsStoreShape> => {
  store ??= new Store<SettingsStoreShape>({ name: 'settings', defaults: DEFAULT_SETTINGS });
  return store;
};

/** The full current settings — electron-store merges any field missing on disk (e.g. added in a newer version) with `defaults`. */
export const readSettings = (): AppSettings => getStore().store;

/** Merges `data` over the current settings and writes atomically. */
export const writeSettings = (data: Partial<AppSettings>): void => {
  getStore().set(data);
};

/**
 * The `mcpServers` field — owned by `mcp/` (its CRUD composes these two in
 * `mcp/mcp.data.ts`). Returns `[]` when the field is absent (fresh file) or
 * holds a non-array value (corrupt file).
 */
export const readStoredMcpServers = (): McpServer[] => {
  const value = getStore().get('mcpServers');
  return Array.isArray(value) ? value : [];
};

/** Replaces the whole `mcpServers` field atomically. */
export const writeStoredMcpServers = (servers: McpServer[]): void => {
  getStore().set('mcpServers', servers);
};
