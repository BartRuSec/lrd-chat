import Database from 'better-sqlite3';
import { app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import type { Session, Category, Message, MessageToolCall, Attachment, AttachmentMeta, McpServer, NewMcpServerInput, SessionSearchHit } from '../types.js';
import { searchChatContent } from './ftsSearch.js';
import { MCP_DEFAULT_TOOL_CALLS_PER_TURN } from '@lrdchat/constants';
import { initSchema } from './migrate.js';

export { initSchema };

/**
 * `app.getPath('userData')` resolves natively per platform (Windows
 * `%APPDATA%\<app name>`, macOS `~/Library/Application Support/<app name>`,
 * Linux `~/.config/<app name>`) and already includes the app-name segment —
 * no manual path.join with a hardcoded name needed. `packages/electron/package.json`
 * carries `productName` so this resolves to the same folder in dev and in a
 * packaged (DMG/installer) build.
 */
export function getDbDir(): string {
  return app.getPath('userData');
}

export function getDbPath(): string {
  return path.join(getDbDir(), 'lrd-chat.db');
}

let db: Database.Database | null = null;
let activeDbPath: string | null = null;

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
    const dbPath = activeDbPath ?? getDbPath();
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    db = new Database(dbPath);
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
  tool_calls: string | null;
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
  let toolCalls: MessageToolCall[] | undefined;
  if (row.tool_calls) {
    try {
      const parsed: unknown = JSON.parse(row.tool_calls);
      if (Array.isArray(parsed)) toolCalls = parsed as MessageToolCall[];
    } catch {
      toolCalls = undefined;
    }
  }
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    content: row.content,
    model: row.model ?? undefined,
    createdAt: row.created_at,
    ...(toolCalls ? { toolCalls } : {}),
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
    INSERT INTO messages (id, session_id, role, content, model, created_at, tool_calls)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    message.id,
    message.sessionId,
    message.role,
    message.content,
    message.model ?? null,
    now,
    message.toolCalls && message.toolCalls.length > 0 ? JSON.stringify(message.toolCalls) : null,
  );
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
