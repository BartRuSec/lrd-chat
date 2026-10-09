import type { Migration } from './types.js';

interface OldMcpServerRow {
  id: string;
  type: 'stdio' | 'http';
  command: string | null;
  args: string | null;
  url: string | null;
  headers: string | null;
  env: string | null;
  api_key: string | null;
  allow_attachments: number | null;
  max_tool_calls: number | null;
}

// A frozen copy of MCP_DEFAULT_TOOL_CALLS_PER_TURN (@lrd-chat/shared/constants) — this
// migration must stay self-contained so a future change to the live constant
// (or to the shared mcpConfigJson serializer) can never silently reinterpret
// a historical migration.
const MCP_DEFAULT_TOOL_CALLS_PER_TURN = 8;

const parseJsonObject = (raw: string | null): Record<string, string> | undefined => {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, string>;
  } catch {
    // fall through
  }
  return undefined;
};

const parseJsonArray = (raw: string | null): string[] | undefined => {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed as string[];
  } catch {
    // fall through
  }
  return undefined;
};

/**
 * Consolidates `mcp_servers`' many typed columns (command/args/url/headers/
 * env/api_key/allow_attachments/max_tool_calls) into one `config_json`
 * column — the same JSON body the dialog's JSON view and the export feature
 * use. `id`/`name`/`type`/`enabled`/timestamps stay real columns (identity +
 * what the app filters/routes on).
 *
 * The logic below is written inline rather than imported from
 * `@lrd-chat/shared/mcpConfigJson` on purpose — a migration must stay frozen so a
 * later change to that shared module can never silently reinterpret this
 * historical conversion.
 */
export const migration0003: Migration = {
  version: 3,
  description: 'Consolidate mcp_servers connection fields into a single config_json column',
  // Self-manages its own BEGIN/COMMIT/ROLLBACK in up() below — the runner must
  // NOT wrap it in a transaction, or the inner BEGIN would throw "cannot start
  // a transaction within a transaction". See the `transactional` field in
  // `types.ts` and the runner doc comment in `migrate.ts`.
  transactional: false,
  up(db) {
    db.exec('BEGIN');
    try {
      db.exec('ALTER TABLE mcp_servers ADD COLUMN config_json TEXT');

      const rows = db
        .prepare(
          'SELECT id, type, command, args, url, headers, env, api_key, allow_attachments, max_tool_calls FROM mcp_servers',
        )
        .all() as OldMcpServerRow[];
      const update = db.prepare('UPDATE mcp_servers SET config_json = ? WHERE id = ?');
      for (const row of rows) {
        const body: Record<string, unknown> = { type: row.type };
        if (row.command !== null) body.command = row.command;
        const args = parseJsonArray(row.args);
        if (args) body.args = args;
        if (row.url !== null) body.url = row.url;
        const headers = parseJsonObject(row.headers);
        if (headers) body.headers = headers;
        const env = parseJsonObject(row.env);
        if (env) body.env = env;
        if (row.api_key !== null) body.apiKey = row.api_key;
        if (row.allow_attachments === 0) body.allowAttachments = false;
        const maxToolCalls =
          typeof row.max_tool_calls === 'number' ? row.max_tool_calls : MCP_DEFAULT_TOOL_CALLS_PER_TURN;
        if (maxToolCalls !== MCP_DEFAULT_TOOL_CALLS_PER_TURN) body.maxToolCalls = maxToolCalls;
        update.run(JSON.stringify(body), row.id);
      }

      db.exec(`
        CREATE TABLE mcp_servers_new (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          type TEXT NOT NULL CHECK(type IN ('stdio', 'http')),
          enabled INTEGER NOT NULL DEFAULT 1,
          config_json TEXT NOT NULL,
          created_at INTEGER,
          updated_at INTEGER
        );
        INSERT INTO mcp_servers_new (id, name, type, enabled, config_json, created_at, updated_at)
          SELECT id, name, type, enabled, config_json, created_at, updated_at FROM mcp_servers;
        DROP TABLE mcp_servers;
        ALTER TABLE mcp_servers_new RENAME TO mcp_servers;
      `);

      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  },
};
