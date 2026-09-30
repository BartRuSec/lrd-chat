/**
 * The schema every fresh install starts from — kept always up to date with
 * the latest schema version, NOT frozen at v1.
 *
 * Every schema change touches this file AND adds a migration under
 * `migrations/`, in lockstep: the migration carries EXISTING installs
 * forward via `ALTER`/etc, while this file lets a fresh install (`user_version
 * = 0`) reach the same end state in one `CREATE TABLE`, without replaying an
 * ever-growing chain of historical migrations. `BASE_VERSION` must always
 * equal the highest migration version — bump it whenever a change lands
 * here. See `migrate.ts` for why fresh installs and upgrades share one loop
 * (fresh install: exec this SQL → `user_version = BASE_VERSION` → the
 * migration loop for `version > current` comes up empty because the base is
 * already current), and `docs/CONVENTIONS.md` → Schema Migrations for the
 * full rule.
 */
export const BASE_VERSION = 6;

export const BASE_SCHEMA_SQL = `
  CREATE TABLE categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    collapsed INTEGER NOT NULL DEFAULT 0,
    description TEXT NOT NULL DEFAULT '',
    auto_classify_active INTEGER NOT NULL DEFAULT 0,
    embedding BLOB,
    embedding_model TEXT,
    embedding_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER,
    updated_at INTEGER
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    model TEXT NOT NULL,
    system_prompt TEXT,
    category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    sort_order INTEGER,
    created_at INTEGER,
    updated_at INTEGER
  );

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    model TEXT,
    created_at INTEGER,
    tool_calls TEXT
  );

  CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
    filename TEXT,
    mime_type TEXT,
    data BLOB,
    size INTEGER,
    extracted_text TEXT,
    extracted_by TEXT
  );

  CREATE TABLE mcp_servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('stdio', 'http')),
    enabled INTEGER NOT NULL DEFAULT 1,
    config_json TEXT NOT NULL,
    created_at INTEGER,
    updated_at INTEGER
  );

  CREATE INDEX idx_sessions_category ON sessions(category_id);
  CREATE INDEX idx_messages_session ON messages(session_id);
  CREATE INDEX idx_attachments_message ON attachments(message_id);

  CREATE VIRTUAL TABLE messages_fts USING fts5(
    message_id UNINDEXED,
    session_id UNINDEXED,
    role UNINDEXED,
    content,
    tokenize = 'trigram'
  );
`;
