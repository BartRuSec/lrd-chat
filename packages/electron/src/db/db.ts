import Database from 'better-sqlite3';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import type { Session, Category, Message, Attachment, AttachmentMeta, McpServer, NewMcpServerInput, SessionSearchHit } from '../types.js';
import { searchChatContent } from './ftsSearch.js';
import { MCP_DEFAULT_TOOL_CALLS_PER_TURN } from '@lrdchat/constants';

export const DB_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'lrd-chat');
export const DB_PATH = path.join(DB_DIR, 'lrd-chat.db');

/** Highest schema version created/migrated to. */
const SCHEMA_VERSION = 12;

let db: Database.Database | null = null;
let activeDbPath: string = DB_PATH;

/**
 * Test seam — redirect the singleton to an alternate file BEFORE the first
 * `getDb()` call (unit tests run against a temp file, never the user DB).
 */
export function setDbPathForTests(p: string): void {
  if (db) throw new Error('setDbPathForTests must be called before the first getDb()');
  activeDbPath = p;
}

export function getDb(): Database.Database {
  if (!db) {
    const dir = path.dirname(activeDbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    db = new Database(activeDbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    initSchema(db);
  }
  return db;
}

interface SessionRow {
  id: string;
  name: string;
  model: string;
  system_prompt: string | null;
  category_id: string | null;
  created_at: number;
  updated_at: number;
}

interface MessageRow {
  id: string;
  session_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model: string | null;
  created_at: number;
}

interface AttachmentMetaRow {
  id: string;
  messageId: string;
  filename: string;
  mimeType: string;
  size: number;
  extractedBy: string | null;
}

interface McpServerRow {
  id: string;
  name: string;
  type: 'stdio' | 'http';
  command: string | null;
  args: string | null;
  url: string | null;
  headers: string | null;
  env: string | null;
  api_key: string | null;
  enabled: number;
  allow_attachments: number | null;
  max_tool_calls: number | null;
  created_at: number;
  updated_at: number;
}

function rowToSession(row: SessionRow): Session {
  return {
    id: row.id,
    name: row.name,
    model: row.model,
    systemPrompt: row.system_prompt ?? '',
    categoryId: row.category_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface CategoryRow {
  id: string;
  name: string;
  sort_order: number;
  /** Persisted collapse state (schema v12): 0 = expanded, 1 = collapsed. */
  collapsed: number;
  created_at: number;
  updated_at: number;
}

function rowToCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    name: row.name,
    collapsed: row.collapsed === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToMessage(row: MessageRow): Message {
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    content: row.content,
    model: row.model ?? undefined,
    createdAt: row.created_at,
  };
}

function rowToMcpServer(row: McpServerRow): McpServer {
  let args: string[] | undefined;
  if (row.args) {
    try {
      const parsed: unknown = JSON.parse(row.args);
      if (Array.isArray(parsed)) args = parsed as string[];
    } catch {
      args = undefined;
    }
  }
  let headers: Record<string, string> | undefined;
  if (row.headers) {
    try {
      const parsed: unknown = JSON.parse(row.headers);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        headers = parsed as Record<string, string>;
      }
    } catch {
      headers = undefined;
    }
  }
  let env: Record<string, string> | undefined;
  if (row.env) {
    try {
      const parsed: unknown = JSON.parse(row.env);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        env = parsed as Record<string, string>;
      }
    } catch {
      env = undefined;
    }
  }
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    command: row.command ?? undefined,
    args,
    url: row.url ?? undefined,
    headers,
    env,
    apiKey: row.api_key ?? undefined,
    enabled: row.enabled === 1,
    // Pre-v7 rows read back as 1 via the column default.
    allowAttachments: row.allow_attachments !== 0,
    // The column is NOT NULL (default 8); the guard is defensive.
    maxToolCalls: typeof row.max_tool_calls === 'number' ? row.max_tool_calls : MCP_DEFAULT_TOOL_CALLS_PER_TURN,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const CREATE_SCHEMA_V3 = `
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    model TEXT NOT NULL,
    system_prompt TEXT,
    created_at INTEGER,
    updated_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    model TEXT,
    created_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
    filename TEXT,
    mime_type TEXT,
    data BLOB,
    size INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);
  CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);
`;

/** MCP server configurations (schema v4). */
const MCP_SERVERS_DDL = `
  CREATE TABLE IF NOT EXISTS mcp_servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('stdio', 'http')),
    command TEXT,
    args TEXT,
    url TEXT,
    headers TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER,
    updated_at INTEGER
  );
`;

/** Full schema for fresh installs — v3 DDL plus `mcp_servers`. */
const CREATE_SCHEMA_V4 = CREATE_SCHEMA_V3 + MCP_SERVERS_DDL;

/**
 * v4 → v5 migration: add the two nullable per-server credential columns to
 * `mcp_servers` — `env` (JSON, same pattern as `headers`) and `api_key`.
 */
const MCP_SERVERS_V5_MIGRATION = `
  ALTER TABLE mcp_servers ADD COLUMN env TEXT;
  ALTER TABLE mcp_servers ADD COLUMN api_key TEXT;
`;

/** Full schema for fresh installs at v5. */
const CREATE_SCHEMA_V5 = CREATE_SCHEMA_V4 + MCP_SERVERS_V5_MIGRATION;

/**
 * v5 → v6 migration: cache text an MCP tool extracted from an attachment, so
 * a re-sent history turn does not re-run the extraction tool on every
 * request (a 60 s tool call per attachment per round, otherwise).
 */
const ATTACHMENTS_V6_MIGRATION = `
  ALTER TABLE attachments ADD COLUMN extracted_text TEXT;
  ALTER TABLE attachments ADD COLUMN extracted_by TEXT;
`;

/** Full schema for fresh installs at v6. */
const CREATE_SCHEMA_V6 = CREATE_SCHEMA_V5 + ATTACHMENTS_V6_MIGRATION;

/**
 * v6 → v7 migration: whether a server's tools may be used on attachments.
 * Defaults to 1 — a connected server is assumed usable until the user says
 * otherwise, which keeps existing installs behaving as before.
 */
const MCP_SERVERS_V7_MIGRATION = `
  ALTER TABLE mcp_servers ADD COLUMN allow_attachments INTEGER NOT NULL DEFAULT 1;
`;

/** Full schema for fresh installs at v7. */
const CREATE_SCHEMA_V7 = CREATE_SCHEMA_V6 + MCP_SERVERS_V7_MIGRATION;

/** v7 → v8 migration: per-server per-turn tool-call limit. Default 8 —
 *  existing servers keep the behavior the app had when the cap was hardcoded. */
const MCP_SERVERS_V8_MIGRATION = `
  ALTER TABLE mcp_servers ADD COLUMN max_tool_calls INTEGER NOT NULL DEFAULT 8;
`;

/** Full schema for fresh installs at v8. */
const CREATE_SCHEMA_V8 = CREATE_SCHEMA_V7 + MCP_SERVERS_V8_MIGRATION;

/**
 * v8 → v9 migration: FTS5 shadow table over user/assistant message content
 * (chat content search). The `trigram` tokenizer gives case-insensitive
 * substring `MATCH`; `message_id`/`session_id`/`role` ride along UNINDEXED
 * (the table is populated with user/assistant rows only — `session_id` is
 * the delete-by-session key). The backfill is a no-op on fresh installs
 * (no message rows exist yet) and a one-shot bulk index build on existing
 * installs — paid once, on the next launch.
 */
const MESSAGES_FTS_V9_DDL = `
  CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    message_id UNINDEXED,
    session_id UNINDEXED,
    role UNINDEXED,
    content,
    tokenize = 'trigram'
  );
  INSERT INTO messages_fts (message_id, session_id, role, content)
    SELECT id, session_id, role, content
    FROM messages WHERE role IN ('user', 'assistant');
`;

/** Full schema for fresh installs at v9. */
const CREATE_SCHEMA_V9 = CREATE_SCHEMA_V8 + MESSAGES_FTS_V9_DDL;

/**
 * v9 → v10 migration: `sessions.sort_order` — the user-defined sidebar row
 * order (drag & drop). Lower value = higher in the list. The backfill
 * freezes the CURRENT visible order (`updated_at DESC`, tie-break `id ASC`)
 * into `sort_order`, so existing installs see exactly the list they had
 * before the upgrade; a no-op on fresh installs (no rows).
 */
const SESSIONS_V10_DDL = `
  ALTER TABLE sessions ADD COLUMN sort_order INTEGER;
  UPDATE sessions SET sort_order = (
    SELECT COUNT(*) FROM sessions s2
    WHERE s2.updated_at > sessions.updated_at
       OR (s2.updated_at = sessions.updated_at AND s2.id < sessions.id)
  );
`;

/** Full schema for fresh installs at v10. */
const CREATE_SCHEMA_V10 = CREATE_SCHEMA_V9 + SESSIONS_V10_DDL;

/**
 * v10 → v11 migration: named session categories — a `categories` table plus
 * the nullable `sessions.category_id` FK. `ON DELETE SET NULL` unassigns a
 * category's sessions when the category is deleted (the `'only'` delete mode
 * is a single un-transactioned DELETE — FK enforcement rides on `getDb()`'s
 * connection-level `PRAGMA foreign_keys = ON`). Non-destructive: existing
 * sessions keep their data and read back as top level (`category_id` NULL).
 */
const CATEGORIES_V11_DDL = `
  CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    created_at INTEGER,
    updated_at INTEGER
  );
  ALTER TABLE sessions ADD COLUMN category_id TEXT REFERENCES categories(id) ON DELETE SET NULL;
  CREATE INDEX IF NOT EXISTS idx_sessions_category ON sessions(category_id);
`;

/** Full schema for fresh installs at v11. */
const CREATE_SCHEMA_V11 = CREATE_SCHEMA_V10 + CATEGORIES_V11_DDL;

/**
 * v11 → v12: per-category collapse state — a `collapsed` flag on
 * `categories` (0 = expanded, the pre-v12 behaviour).
 *
 * INCREMENTAL-ONLY on purpose: this is the v11→v12 delta and contains
 * ONLY the new ALTER. It must NOT concatenate CATEGORIES_V11_DDL — that
 * DDL includes the non-idempotent
 * `ALTER TABLE sessions ADD COLUMN category_id`, which was already
 * applied at v11. Re-applying it throws "duplicate column name:
 * category_id" on the fresh-install path and re-adds the column on the
 * migrateV11ToV12 path (where the `collapsed` ALTER would then be the
 * duplicate).
 *
 * Non-destructive ALTER; every existing category reads back expanded.
 * No backfill.
 */
const CATEGORIES_V12_DDL = `
  ALTER TABLE categories ADD COLUMN collapsed INTEGER NOT NULL DEFAULT 0;
`;

/** Full schema for fresh installs at v12 (v11 full schema + v12 delta). */
const CREATE_SCHEMA_V12 = CREATE_SCHEMA_V11 + CATEGORIES_V12_DDL;

/**
 * v1 → v2: rebuild messages/attachments so foreign keys cascade on delete
 * (deleting a session used to throw an FK violation when attachments existed).
 */
function migrateV1ToV2(db: Database.Database): void {
  db.exec(`
    PRAGMA foreign_keys = OFF;
    CREATE TABLE messages_new (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER
    );
    INSERT INTO messages_new (id, session_id, role, content, created_at)
      SELECT id, session_id, role, content, created_at FROM messages;
    DROP TABLE messages;
    ALTER TABLE messages_new RENAME TO messages;
    CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);

    CREATE TABLE attachments_new (
      id TEXT PRIMARY KEY,
      message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
      filename TEXT,
      mime_type TEXT,
      data BLOB,
      size INTEGER
    );
    INSERT INTO attachments_new (id, message_id, filename, mime_type, data, size)
      SELECT id, message_id, filename, mime_type, data, size FROM attachments;
    DROP TABLE attachments;
    ALTER TABLE attachments_new RENAME TO attachments;
    CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);
    PRAGMA foreign_keys = ON;
  `);
  db.pragma('user_version = 2');
}

/**
 * v2 → v3: add the nullable `model` column to messages (the per-request
 * model that generated each assistant message). A single non-destructive
 * ALTER TABLE — no table rebuild needed (unlike v2); legacy rows → NULL.
 */
function migrateV2ToV3(db: Database.Database): void {
  db.exec('ALTER TABLE messages ADD COLUMN model TEXT;');
  db.pragma('user_version = 3');
}

/**
 * v3 → v4: add the `mcp_servers` table (MCP server configurations). A
 * single non-destructive CREATE TABLE IF NOT EXISTS — existing data is
 * untouched.
 */
function migrateV3ToV4(db: Database.Database): void {
  db.exec(MCP_SERVERS_DDL);
  db.pragma('user_version = 4');
}

/**
 * v4 → v5: add the nullable `env` (JSON) and `api_key` columns to
 * `mcp_servers` (per-server credentials). Non-destructive ALTER TABLE —
 * existing rows → NULL → `undefined`.
 */
function migrateV4ToV5(db: Database.Database): void {
  db.exec(MCP_SERVERS_V5_MIGRATION);
  db.pragma('user_version = 5');
}

/**
 * v5 → v6: add the nullable `extracted_text` and `extracted_by` columns to
 * `attachments` (MCP extraction cache). Non-destructive ALTER TABLE —
 * existing rows → NULL → `undefined`.
 */
function migrateV5ToV6(db: Database.Database): void {
  db.exec(ATTACHMENTS_V6_MIGRATION);
  db.pragma('user_version = 6');
}

/**
 * v6 → v7: add `mcp_servers.allow_attachments` (whether this server's tools
 * may read attached files). Non-destructive ALTER TABLE, default 1.
 */
function migrateV6ToV7(db: Database.Database): void {
  db.exec(MCP_SERVERS_V7_MIGRATION);
  db.pragma('user_version = 7');
}

/**
 * v7 → v8: add `mcp_servers.max_tool_calls` (per-server per-turn tool-call
 * limit, 0 = unlimited). Non-destructive ALTER TABLE, default 8.
 */
function migrateV7ToV8(db: Database.Database): void {
  db.exec(MCP_SERVERS_V8_MIGRATION);
  db.pragma('user_version = 8');
}

/**
 * v8 → v9: add the `messages_fts` FTS5 shadow table (chat content search)
 * and backfill it from the existing user/assistant rows (system rows are
 * never indexed). Non-destructive — sessions/messages/attachments are
 * untouched.
 */
function migrateV8ToV9(db: Database.Database): void {
  db.exec(MESSAGES_FTS_V9_DDL);
  db.pragma('user_version = 9');
}

/**
 * v9 → v10: add `sessions.sort_order` (user-defined sidebar order, lower =
 * higher) and freeze the current `updated_at DESC` (id ASC tie-break) order
 * into it. Non-destructive ALTER TABLE + one-shot backfill.
 */
function migrateV9ToV10(db: Database.Database): void {
  db.exec(SESSIONS_V10_DDL);
  db.pragma('user_version = 10');
}

/**
 * v10 → v11: add the `categories` table and the nullable
 * `sessions.category_id` FK (see CATEGORIES_V11_DDL). Non-destructive
 * CREATE + ALTER — every existing session lands at the top level
 * (`category_id` NULL, exactly today's view); no backfill needed.
 */
function migrateV10ToV11(db: Database.Database): void {
  db.exec(CATEGORIES_V11_DDL);
  db.pragma('user_version = 11');
}

/**
 * v11 → v12: add `categories.collapsed` (see CATEGORIES_V12_DDL).
 * Non-destructive — every existing category starts expanded.
 */
function migrateV11ToV12(db: Database.Database): void {
  db.exec(CATEGORIES_V12_DDL);
  db.pragma('user_version = 12');
}

export function initSchema(db: Database.Database): void {
  const version = db.pragma('user_version', { simple: true }) as number;

  if (version === SCHEMA_VERSION) return;

  if (version === 0) {
    // Fresh install, or a legacy v1 database (never versioned). Legacy DBs
    // already have the tables, so migrate; fresh ones get the v3 schema.
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('sessions', 'messages', 'attachments')")
      .all() as Array<{ name: string }>;
    if (tables.length > 0) {
      migrateV1ToV2(db);
      migrateV2ToV3(db);
      migrateV3ToV4(db);
      migrateV4ToV5(db);
      migrateV5ToV6(db);
      migrateV6ToV7(db);
      migrateV7ToV8(db);
      migrateV8ToV9(db);
      migrateV9ToV10(db);
      migrateV10ToV11(db);
      migrateV11ToV12(db);
      return;
    }
    db.exec(CREATE_SCHEMA_V12);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
    return;
  }

  if (version === 1) {
    migrateV1ToV2(db);
    migrateV2ToV3(db);
    migrateV3ToV4(db);
    migrateV4ToV5(db);
    migrateV5ToV6(db);
    migrateV6ToV7(db);
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    migrateV9ToV10(db);
    migrateV10ToV11(db);
    migrateV11ToV12(db);
    return;
  }

  if (version === 2) {
    migrateV2ToV3(db);
    migrateV3ToV4(db);
    migrateV4ToV5(db);
    migrateV5ToV6(db);
    migrateV6ToV7(db);
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    migrateV9ToV10(db);
    migrateV10ToV11(db);
    migrateV11ToV12(db);
    return;
  }

  if (version === 3) {
    migrateV3ToV4(db);
    migrateV4ToV5(db);
    migrateV5ToV6(db);
    migrateV6ToV7(db);
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    migrateV9ToV10(db);
    migrateV10ToV11(db);
    migrateV11ToV12(db);
    return;
  }

  if (version === 4) {
    migrateV4ToV5(db);
    migrateV5ToV6(db);
    migrateV6ToV7(db);
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    migrateV9ToV10(db);
    migrateV10ToV11(db);
    migrateV11ToV12(db);
    return;
  }

  if (version === 5) {
    migrateV5ToV6(db);
    migrateV6ToV7(db);
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    migrateV9ToV10(db);
    migrateV10ToV11(db);
    migrateV11ToV12(db);
    return;
  }

  if (version === 6) {
    migrateV6ToV7(db);
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    migrateV9ToV10(db);
    migrateV10ToV11(db);
    migrateV11ToV12(db);
    return;
  }

  if (version === 7) {
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    migrateV9ToV10(db);
    migrateV10ToV11(db);
    migrateV11ToV12(db);
    return;
  }

  if (version === 8) {
    migrateV8ToV9(db);
    migrateV9ToV10(db);
    migrateV10ToV11(db);
    migrateV11ToV12(db);
    return;
  }

  if (version === 9) {
    migrateV9ToV10(db);
    migrateV10ToV11(db);
    migrateV11ToV12(db);
    return;
  }

  if (version === 10) {
    migrateV10ToV11(db);
    migrateV11ToV12(db);
    return;
  }

  if (version === 11) {
    migrateV11ToV12(db);
    return;
  }

  throw new Error(`Unsupported database schema version: ${version}`);
}

export function createSession(session: Omit<Session, 'createdAt' | 'updatedAt' | 'categoryId'>): Session {
  const now = Date.now();
  const db = getDb();
  // Top of the list: below the current minimum (0 for the first session).
  // Values drift negative over the app's life — intentional, harmless
  // (order is by value, unbounded INTEGER); every drag rewrites 0..n-1.
  const minRow = db.prepare('SELECT MIN(sort_order) AS min_so FROM sessions').get() as { min_so: number | null };
  const sortOrder = minRow.min_so === null ? 0 : minRow.min_so - 1;
  const stmt = db.prepare(`
    INSERT INTO sessions (id, name, model, system_prompt, created_at, updated_at, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    session.id,
    session.name,
    session.model,
    session.systemPrompt || null,
    now,
    now,
    sortOrder
  );
  // New sessions always start at the top level — assignment is menu-only
  // (`setSessionCategory`), so the column is not part of the input.
  return { ...session, categoryId: null, createdAt: now, updatedAt: now };
}

export function deleteSession(id: string): void {
  const db = getDb();
  // Explicit BEGIN/COMMIT rather than db.transaction(): the two deletes must
  // be atomic together (the FTS shadow table has no FK to sessions), and
  // the shimmed node:sqlite test handle has no .transaction() method.
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM messages_fts WHERE session_id = ?').run(id);
    // Cascades (schema v2) remove messages and their attachments in one statement.
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');
}

export function renameSession(id: string, name: string): void {
  const db = getDb();
  const stmt = db.prepare('UPDATE sessions SET name = ?, updated_at = ? WHERE id = ?');
  stmt.run(name, Date.now(), id);
}

export function getSession(id: string): Session | null {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM sessions WHERE id = ?');
  const row = stmt.get(id) as SessionRow | undefined;
  return row ? rowToSession(row) : null;
}

export function getAllSessions(): Session[] {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM sessions ORDER BY sort_order ASC, id ASC');
  return (stmt.all() as SessionRow[]).map(rowToSession);
}

/**
 * Rewrites `sort_order` over the provided ids (index = list position,
 * top-first). Only the provided ids are rewritten — omitted sessions (only
 * the hidden pending "New Chat" can be omitted; its negative sort_order
 * keeps it ahead of the 0..n-1 block) keep their stored value. Every
 * provided id must exist: the unknown-id check is a PRE-CHECK before
 * `BEGIN`, so on failure nothing is written and the order is simply
 * untouched (there is no rollback to speak of).
 */
export function reorderSessions(orderedIds: string[]): void {
  const db = getDb();
  const stored = (db.prepare('SELECT id FROM sessions').all() as Array<{ id: string }>).map((r) => r.id);
  const storedSet = new Set(stored);
  for (const id of orderedIds) {
    if (!storedSet.has(id)) throw new Error(`reorderSessions: unknown session id '${id}'`);
  }
  // Explicit BEGIN/COMMIT, same reason as deleteSession: the node:sqlite
  // test shim has no .transaction() method.
  db.exec('BEGIN');
  try {
    const stmt = db.prepare('UPDATE sessions SET sort_order = ? WHERE id = ?');
    orderedIds.forEach((id, index) => stmt.run(index, id));
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');
}

/**
 * Creates a category at the END of the user-defined order: `sort_order` is
 * the current maximum + 1, with an explicit NULL guard — `MAX()` of an empty
 * table is NULL and `NULL + 1 = NULL` would violate the NOT NULL column
 * (and a stored NULL would sort first under `ORDER BY sort_order ASC`).
 */
export function createCategory(name: string): Category {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new Error('createCategory: name must not be empty');
  const now = Date.now();
  const id = crypto.randomUUID();
  const db = getDb();
  const maxRow = db.prepare('SELECT MAX(sort_order) AS max_so FROM categories').get() as { max_so: number | null };
  const sortOrder = maxRow.max_so === null ? 0 : maxRow.max_so + 1;
  db.prepare('INSERT INTO categories (id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, trimmed, sortOrder, now, now);
  return { id, name: trimmed, collapsed: false, createdAt: now, updatedAt: now };
}

export function getAllCategories(): Category[] {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM categories ORDER BY sort_order ASC, id ASC');
  return (stmt.all() as CategoryRow[]).map(rowToCategory);
}

export function getCategory(id: string): Category | null {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM categories WHERE id = ?');
  const row = stmt.get(id) as CategoryRow | undefined;
  return row ? rowToCategory(row) : null;
}

/**
 * Renames a category and returns the refreshed row, or `null` for unknown
 * ids (so the IPC handler can surface a clean "not found" error). Sessions
 * are untouched — the FK references the id, not the name.
 */
export function renameCategory(id: string, name: string): Category | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new Error('renameCategory: name must not be empty');
  const db = getDb();
  db.prepare('UPDATE categories SET name = ?, updated_at = ? WHERE id = ?').run(trimmed, Date.now(), id);
  return getCategory(id);
}

/**
 * Deletes a category. The unknown-id check is a PRE-CHECK so a bad id
 * throws before anything is written.
 *
 * - `'with-sessions'`: one explicit transaction — per-session `messages_fts`
 *   rows (the FTS shadow table has no FK to sessions), then the sessions
 *   themselves (cascades messages/attachments), then the category.
 * - `'only'`: NO transaction — a single DELETE unassigns the category's
 *   sessions via the FK `ON DELETE SET NULL`. FK enforcement rides on
 *   `getDb()`'s connection-level `PRAGMA foreign_keys = ON`; the pragma is
 *   a no-op inside a transaction, so wrapping this in BEGIN/COMMIT with
 *   scoped pragma handling would silently leave SET NULL off.
 */
export function deleteCategory(id: string, mode: 'with-sessions' | 'only'): void {
  const db = getDb();
  const existing = db.prepare('SELECT id FROM categories WHERE id = ?').get(id);
  if (!existing) throw new Error(`deleteCategory: unknown category id '${id}'`);
  if (mode === 'with-sessions') {
    // Explicit BEGIN/COMMIT rather than db.transaction(): the node:sqlite
    // test shim has no .transaction() method (same reason as deleteSession).
    db.exec('BEGIN');
    try {
      const sessions = db.prepare('SELECT id FROM sessions WHERE category_id = ?').all(id) as Array<{ id: string }>;
      const ftsStmt = db.prepare('DELETE FROM messages_fts WHERE session_id = ?');
      const sessionStmt = db.prepare('DELETE FROM sessions WHERE id = ?');
      for (const { id: sessionId } of sessions) {
        ftsStmt.run(sessionId);
        sessionStmt.run(sessionId);
      }
      db.prepare('DELETE FROM categories WHERE id = ?').run(id);
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    db.exec('COMMIT');
  } else {
    db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  }
}

/**
 * Exact mirror of `reorderSessions` for the category order: rewrites
 * `sort_order = 0..n-1` (top-first) over the given ids, all in one
 * transaction. Unknown ids throw in the pre-check, before `BEGIN`.
 */
export function reorderCategories(orderedIds: string[]): void {
  const db = getDb();
  const stored = (db.prepare('SELECT id FROM categories').all() as Array<{ id: string }>).map((r) => r.id);
  const storedSet = new Set(stored);
  for (const id of orderedIds) {
    if (!storedSet.has(id)) throw new Error(`reorderCategories: unknown category id '${id}'`);
  }
  db.exec('BEGIN');
  try {
    const stmt = db.prepare('UPDATE categories SET sort_order = ? WHERE id = ?');
    orderedIds.forEach((id, index) => stmt.run(index, id));
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');
}

/**
 * Toggles a category's persisted collapse state. The unknown-id check is
 * a PRE-CHECK so a bad id throws before anything is written (same
 * contract as deleteCategory). Deliberately no `updated_at` bump —
 * collapse is a view setting, not category content.
 */
export function setCategoryCollapsed(id: string, collapsed: boolean): void {
  const db = getDb();
  const existing = db.prepare('SELECT id FROM categories WHERE id = ?').get(id);
  if (!existing) throw new Error(`setCategoryCollapsed: unknown category id '${id}'`);
  db.prepare('UPDATE categories SET collapsed = ? WHERE id = ?').run(collapsed ? 1 : 0, id);
}

/**
 * Assigns a session to a category (`null` = top level) and returns the
 * refreshed session. Exactly one category per session — the single-column
 * UPDATE clears the previous assignment by construction. Deliberately no
 * `updated_at` bump: assignment is not activity. The session is appended
 * at the END of the destination list (`sort_order` = that list's MAX + 1)
 * — a deterministic insertion order the GUI no longer re-sorts.
 */
export function setSessionCategory(sessionId: string, categoryId: string | null): Session {
  const db = getDb();
  const sessionRow = db.prepare('SELECT id FROM sessions WHERE id = ?').get(sessionId);
  if (!sessionRow) throw new Error(`setSessionCategory: unknown session id '${sessionId}'`);
  if (categoryId !== null) {
    const catRow = db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId);
    if (!catRow) throw new Error(`setSessionCategory: unknown category id '${categoryId}'`);
  }
  // Append at the END of the destination list: sort_order = that list's
  // current MAX + 1 (COALESCE guards the empty-list NULL → 0). The
  // top-level list is the NULL category_id subsequence. Every session
  // always has a non-NULL sort_order (v10 backfill + createSession).
  const maxRow = (categoryId === null
    ? db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS so FROM sessions WHERE category_id IS NULL').get()
    : db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS so FROM sessions WHERE category_id = ?').get(categoryId)
  ) as { so: number };
  db.prepare('UPDATE sessions SET category_id = ?, sort_order = ? WHERE id = ?').run(categoryId, maxRow.so, sessionId);
  const refreshed = getSession(sessionId);
  if (!refreshed) throw new Error(`setSessionCategory: session '${sessionId}' vanished before refresh`);
  return refreshed;
}

export function addMessage(message: Omit<Message, 'createdAt'>): Message {
  const now = Date.now();
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO messages (id, session_id, role, content, model, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  stmt.run(message.id, message.sessionId, message.role, message.content, message.model ?? null, now);
  // FTS shadow table: index every row EXCEPT system markers (search scope is
  // user + assistant only — the single write path for all message roles).
  if (message.role !== 'system') {
    db.prepare('INSERT INTO messages_fts (message_id, session_id, role, content) VALUES (?, ?, ?, ?)')
      .run(message.id, message.sessionId, message.role, message.content);
  }
  return { ...message, createdAt: now };
}

/**
 * Chat content search (all sessions, user/assistant messages only) — the
 * backing query for the `session:search` IPC channel.
 */
export function searchSessionsByContent(rawQuery: string): SessionSearchHit[] {
  return searchChatContent(getDb(), rawQuery);
}

export function getMessages(sessionId: string): Message[] {
  const db = getDb();
  // rowid is the stable insertion order — two rows sharing the same
  // millisecond timestamp cannot swap.
  const stmt = db.prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY rowid ASC');
  const messages = (stmt.all(sessionId) as MessageRow[]).map(rowToMessage);

  const attStmt = db.prepare(`
    SELECT a.id, a.message_id AS messageId, a.filename, a.mime_type AS mimeType, a.size,
           a.extracted_by AS extractedBy
    FROM attachments a
    JOIN messages m ON a.message_id = m.id
    WHERE m.session_id = ?
    ORDER BY a.rowid ASC
  `);
  const rows = attStmt.all(sessionId) as AttachmentMetaRow[];
  const toMeta = (row: AttachmentMetaRow): AttachmentMeta => ({
    id: row.id,
    messageId: row.messageId,
    filename: row.filename,
    mimeType: row.mimeType,
    size: row.size,
    ...(row.extractedBy ? { extractedBy: row.extractedBy } : {}),
  });
  const byMessage = new Map<string, AttachmentMeta[]>();
  for (const row of rows) {
    const list = byMessage.get(row.messageId);
    if (list) {
      list.push(toMeta(row));
    } else {
      byMessage.set(row.messageId, [toMeta(row)]);
    }
  }

  return messages.map((m) => {
    const attachments = byMessage.get(m.id);
    return attachments ? { ...m, attachments } : m;
  });
}

export function addAttachment(attachment: Omit<Attachment, 'size'>): Attachment {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO attachments (id, message_id, filename, mime_type, data, size)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    attachment.id,
    attachment.messageId,
    attachment.filename,
    attachment.mimeType,
    attachment.data,
    attachment.data.byteLength
  );
  return { ...attachment, size: attachment.data.byteLength };
}

/**
 * Everything `files:prepare` needs about one attachment: the bytes (to
 * materialize a path when the original file is gone) plus any cached
 * extraction. Deliberately NOT part of `getMessages` — that row set crosses
 * IPC for the whole session on every load.
 */
export function getAttachmentForPrepare(
  attachmentId: string,
): (Attachment & { extractedText?: string; extractedBy?: string }) | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, message_id AS messageId, filename, mime_type AS mimeType, data, size,
              extracted_text AS extractedText, extracted_by AS extractedBy
       FROM attachments WHERE id = ?`,
    )
    .get(attachmentId) as
    | {
        id: string;
        messageId: string;
        filename: string;
        mimeType: string;
        data: Uint8Array;
        size: number;
        extractedText: string | null;
        extractedBy: string | null;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    messageId: row.messageId,
    filename: row.filename,
    mimeType: row.mimeType,
    data: row.data,
    size: row.size,
    extractedText: row.extractedText ?? undefined,
    extractedBy: row.extractedBy ?? undefined,
  };
}

/**
 * Caches the FULL extracted text; the per-request character cap is applied at
 * composition time, so raising it later does not invalidate the cache.
 */
export function setAttachmentExtraction(attachmentId: string, text: string, by: string): void {
  const db = getDb();
  db.prepare('UPDATE attachments SET extracted_text = ?, extracted_by = ? WHERE id = ?').run(
    text,
    by,
    attachmentId,
  );
}

export function getFile(attachmentId: string): { data: Uint8Array; mime: string } | null {
  const db = getDb();
  const stmt = db.prepare('SELECT data, mime_type FROM attachments WHERE id = ?');
  const row = stmt.get(attachmentId) as { data: Uint8Array; mime_type: string } | null;
  if (!row) return null;
  return { data: row.data, mime: row.mime_type };
}

/** Coerces a stored/supplied limit to a valid value: integer ≥ 0, else the default. */
const normalizeMaxToolCalls = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : MCP_DEFAULT_TOOL_CALLS_PER_TURN;

export function addMcpServer(input: NewMcpServerInput): McpServer {
  const now = Date.now();
  const id = crypto.randomUUID();
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO mcp_servers (id, name, type, command, args, url, headers, enabled, created_at, updated_at, env, api_key, allow_attachments, max_tool_calls)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    id,
    input.name,
    input.type,
    input.command ?? null,
    input.args ? JSON.stringify(input.args) : null,
    input.url ?? null,
    input.headers ? JSON.stringify(input.headers) : null,
    input.enabled ? 1 : 0,
    now,
    now,
    input.env ? JSON.stringify(input.env) : null,
    input.apiKey ?? null,
    input.allowAttachments === false ? 0 : 1,
    normalizeMaxToolCalls(input.maxToolCalls)
  );
  // `maxToolCalls` AFTER `...input` — otherwise the spread re-echoes the
  // input's (possibly absent) value instead of the normalized stored one.
  return {
    ...input,
    allowAttachments: input.allowAttachments !== false,
    maxToolCalls: normalizeMaxToolCalls(input.maxToolCalls),
    id,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Updates every mutable field of an MCP server (full-row UPDATE — covers
 * type switches stdio↔http because the dialog sends the complete config).
 * Returns the refreshed record, or `null` for unknown ids (so the IPC
 * handler can surface a clean "not found" error).
 */
export function updateMcpServer(id: string, input: NewMcpServerInput): McpServer | null {
  const now = Date.now();
  const db = getDb();
  const stmt = db.prepare(`
    UPDATE mcp_servers
    SET name = ?, type = ?, command = ?, args = ?, url = ?, headers = ?, enabled = ?, updated_at = ?, env = ?, api_key = ?, allow_attachments = ?, max_tool_calls = ?
    WHERE id = ?
  `);
  stmt.run(
    input.name,
    input.type,
    input.command ?? null,
    input.args ? JSON.stringify(input.args) : null,
    input.url ?? null,
    input.headers ? JSON.stringify(input.headers) : null,
    input.enabled ? 1 : 0,
    now,
    input.env ? JSON.stringify(input.env) : null,
    input.apiKey ?? null,
    input.allowAttachments === false ? 0 : 1,
    normalizeMaxToolCalls(input.maxToolCalls),
    id
  );
  return getMcpServer(id);
}

export function deleteMcpServer(id: string): void {
  const db = getDb();
  db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
}

export function getAllMcpServers(): McpServer[] {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM mcp_servers ORDER BY created_at ASC, rowid ASC');
  return (stmt.all() as McpServerRow[]).map(rowToMcpServer);
}

export function getMcpServer(id: string): McpServer | null {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM mcp_servers WHERE id = ?');
  const row = stmt.get(id) as McpServerRow | undefined;
  return row ? rowToMcpServer(row) : null;
}

export function setMcpServerEnabled(id: string, enabled: boolean): void {
  const db = getDb();
  const stmt = db.prepare('UPDATE mcp_servers SET enabled = ?, updated_at = ? WHERE id = ?');
  stmt.run(enabled ? 1 : 0, Date.now(), id);
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}
