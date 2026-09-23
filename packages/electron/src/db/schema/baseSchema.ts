/**
 * The schema every fresh install starts from — schema version 1.
 *
 * This file is frozen once merged: it represents the starting point of the
 * migration history, not a running snapshot of "the current schema". Every
 * future schema change (once the product has real installs) is a new file
 * under `migrations/`, never an edit here — see `migrate.ts` for why fresh
 * installs and upgrades share one code path (base schema + migrations
 * applied in the same loop), which is what keeps this file safe to freeze.
 */
export const BASE_VERSION = 1;

export const BASE_SCHEMA_SQL = `
  CREATE TABLE categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    collapsed INTEGER NOT NULL DEFAULT 0,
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
    created_at INTEGER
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
    command TEXT,
    args TEXT,
    url TEXT,
    headers TEXT,
    env TEXT,
    api_key TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    allow_attachments INTEGER NOT NULL DEFAULT 1,
    max_tool_calls INTEGER NOT NULL DEFAULT 8,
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
