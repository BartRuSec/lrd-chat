import type { Migration } from './types.js';

/**
 * MCP server config moved OUT of SQLite into the settings store — the
 * `mcpServers` field of `<userData>/settings.json`, owned by `mcp/` and
 * reached only through `settings.data.ts`'s `readStoredMcpServers`/
 * `writeStoredMcpServers` (see `mcp/AGENTS.md` → Data & persistence).
 *
 * Deliberately NO data migration (pre-release, no shipped installs): existing
 * dev servers are recovered through the new import feature (Settings → MCP
 * Servers → Import), which accepts the file the export button produced
 * (`serializeAllServersJson`'s `{ "mcpServers": { ... } }` document).
 */
export const migration0007: Migration = {
  version: 7,
  description: 'Drop mcp_servers — server config now lives in the settings store',
  up(db) {
    db.exec('DROP TABLE IF EXISTS mcp_servers;');
  },
};
