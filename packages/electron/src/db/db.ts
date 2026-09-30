import Database from 'better-sqlite3';
import { app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import type { Session, Category, CategoryContentInput, Message, MessageToolCall, Attachment, AttachmentMeta, McpServer, NewMcpServerInput, SessionSearchHit } from '../types.js';
import { searchChatContent } from './ftsSearch.js';
import type { ClassifiableCategory } from './embeddingClassifier.js';
import { MCP_DEFAULT_TOOL_CALLS_PER_TURN, MAX_ACTIVE_CLASSIFY_CATEGORIES, CATEGORY_CENTROID_REBUILD_MEMBER_LIMIT } from '@lrdchat/constants';
import { serializeMcpServerConfig, type ParsedMcpServerConfig } from '@lrdchat/mcpConfigJson';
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
  enabled: number;
  config_json: string;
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
  /** Optional extra classification signal (schema v5). */
  description: string;
  /** Whether this category participates in auto-classification (schema v5; renamed from filter_active). */
  auto_classify_active: number;
  /** Cached embedding vector (schema v5) — Float32Array bytes, NULL = not yet computed. */
  embedding: Buffer | null;
  /** The embedding source `embedding` was computed with — `"local:<modelId>"`/`"api:<modelId>"`; a mismatch (model OR provider switched in Settings) invalidates it. */
  embedding_model: string | null;
  /** How many vectors are folded into `embedding` (the seed always counts as 1) — schema v6. Denominator for the running-mean fold. */
  embedding_count: number;
  created_at: number;
  updated_at: number;
}

/** Decodes a cached embedding BLOB back into a Float32Array, or `null` if not yet computed. */
function decodeEmbedding(blob: Buffer | null): Float32Array | null {
  if (!blob) return null;
  // Respect byteOffset/byteLength explicitly — a Buffer's underlying
  // ArrayBuffer may be a larger pooled allocation than this slice.
  return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / Float32Array.BYTES_PER_ELEMENT);
}

/** Encodes a Float32Array for BLOB storage. */
function encodeEmbedding(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

/** Unit-normalizes a vector — every stored/compared embedding is normalized so `cosineSimilarity` is a plain dot product. */
function normalizeVector(vec: Float32Array): Float32Array {
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm);
  return norm === 0 ? vec : Float32Array.from(vec, (v) => v / norm);
}

/**
 * Sum of one or more equal-length vectors — deliberately NOT divided by
 * count or normalized. `categories.embedding` stores this raw running sum
 * (not the normalized centroid) precisely so a session can later be
 * subtracted back out exactly (`unfoldSessionFromCategoryCentroid`) when it
 * leaves the category — normalizing at write time would throw away the
 * magnitude information exact removal needs. Normalization happens once, at
 * READ time (`getActiveClassifiableCategories`), right before comparison.
 */
function sumVectors(vectors: Float32Array[]): Float32Array {
  const dim = vectors[0].length;
  const sum = new Float32Array(dim);
  for (const v of vectors) for (let i = 0; i < dim; i++) sum[i] += v[i];
  return sum;
}

function rowToCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    collapsed: row.collapsed === 1,
    autoClassifyActive: row.auto_classify_active === 1,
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

/** Parses `mcp_servers.config_json` — trusted (this app always wrote it via `serializeMcpServerConfig`); falls back to an empty body if it's ever corrupt. */
function parseConfigJson(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // fall through
  }
  return {};
}

function rowToMcpServer(row: McpServerRow): McpServer {
  const body = parseConfigJson(row.config_json);
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    command: typeof body.command === 'string' ? body.command : undefined,
    args: Array.isArray(body.args) ? (body.args as string[]) : undefined,
    url: typeof body.url === 'string' ? body.url : undefined,
    headers:
      body.headers && typeof body.headers === 'object' && !Array.isArray(body.headers)
        ? (body.headers as Record<string, string>)
        : undefined,
    env:
      body.env && typeof body.env === 'object' && !Array.isArray(body.env)
        ? (body.env as Record<string, string>)
        : undefined,
    apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
    enabled: row.enabled === 1,
    // Pre-v7 rows/inputs read back as true (allowAttachments only ever
    // serialized when explicitly false — see serializeMcpServerConfig).
    allowAttachments: body.allowAttachments !== false,
    maxToolCalls: typeof body.maxToolCalls === 'number' ? body.maxToolCalls : MCP_DEFAULT_TOOL_CALLS_PER_TURN,
    timeout: typeof body.timeout === 'number' ? body.timeout : undefined,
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

export interface ForkSessionParams {
  sourceSessionId: string;
  anchorMessageId: string;
  mode: 'prefix' | 'suffix';
  /** Generated by the caller (the IPC handler), like session:create does. */
  newSessionId: string;
  newName: string;
}

/**
 * Copies a range of one session's messages (and their attachments) into a
 * brand-new session — the shared primitive behind "Fork" (prefix: start..
 * anchor, inclusive) and "Split" (suffix: anchor..end, inclusive).
 *
 * Deliberately does NOT call `addMessage()`/`addAttachment()`: those hardcode
 * `created_at: Date.now()` (or, for attachments, only write 6 of the 8
 * columns) — a fork must preserve the ORIGINAL timestamps/model/tool_calls
 * and every attachment column, or the copy silently loses data. The
 * structural `INSERT ... SELECT ... WHERE id = ?` form below copies whatever
 * the source row actually holds, so it can't drift from `addMessage`'s
 * column list the way a hand-typed re-insert could.
 */
export function forkSession(params: ForkSessionParams): Session {
  const db = getDb();
  const source = getSession(params.sourceSessionId);
  if (!source) throw new Error(`forkSession: source session '${params.sourceSessionId}' not found`);

  const anchorRow = db
    .prepare('SELECT rowid AS rid FROM messages WHERE id = ? AND session_id = ?')
    .get(params.anchorMessageId, params.sourceSessionId) as { rid: number } | undefined;
  if (!anchorRow) {
    throw new Error(`forkSession: anchor message '${params.anchorMessageId}' not in session '${params.sourceSessionId}'`);
  }

  // Explicit BEGIN/COMMIT, same reason as deleteSession/reorderSessions: the
  // node:sqlite test shim has no .transaction() method.
  db.exec('BEGIN');
  try {
    // createSession() issues no transaction of its own, so it enlists in
    // this one and its sort_order/categoryId behavior applies verbatim.
    const newSession = createSession({
      id: params.newSessionId,
      name: params.newName,
      model: source.model,
      systemPrompt: source.systemPrompt,
    });

    const rangeOp = params.mode === 'prefix' ? '<=' : '>=';
    const rows = db
      .prepare(`SELECT id, role FROM messages WHERE session_id = ? AND rowid ${rangeOp} ? ORDER BY rowid ASC`)
      .all(params.sourceSessionId, anchorRow.rid) as Array<{ id: string; role: string }>;

    const insertMessage = db.prepare(`
      INSERT INTO messages (id, session_id, role, content, model, created_at, tool_calls)
      SELECT ?, ?, role, content, model, created_at, tool_calls FROM messages WHERE id = ?
    `);
    const insertFts = db.prepare(`
      INSERT INTO messages_fts (message_id, session_id, role, content)
      SELECT ?, ?, role, content FROM messages WHERE id = ? AND role != 'system'
    `);
    const selectAttachmentIds = db.prepare('SELECT id FROM attachments WHERE message_id = ?');
    const insertAttachment = db.prepare(`
      INSERT INTO attachments (id, message_id, filename, mime_type, data, size, extracted_text, extracted_by)
      SELECT ?, ?, filename, mime_type, data, size, extracted_text, extracted_by FROM attachments WHERE id = ?
    `);

    for (const { id: oldMessageId, role } of rows) {
      const newMessageId = crypto.randomUUID();
      insertMessage.run(newMessageId, newSession.id, oldMessageId);
      if (role !== 'system') {
        insertFts.run(newMessageId, newSession.id, oldMessageId);
      }
      const attachmentIds = selectAttachmentIds.all(oldMessageId) as Array<{ id: string }>;
      for (const { id: oldAttachmentId } of attachmentIds) {
        insertAttachment.run(crypto.randomUUID(), newMessageId, oldAttachmentId);
      }
    }

    db.exec('COMMIT');
    return newSession;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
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
  return {
    id,
    name: trimmed,
    description: '',
    collapsed: false,
    autoClassifyActive: false,
    createdAt: now,
    updatedAt: now,
  };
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
  // Name feeds the embedding text (see categoryEmbeddingText), so a rename must
  // invalidate any cached embedding the same way setCategoryContent does.
  db.prepare(
    'UPDATE categories SET name = ?, embedding = NULL, embedding_model = NULL, embedding_count = 0, updated_at = ? WHERE id = ?'
  ).run(trimmed, Date.now(), id);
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
 * Replaces a category's name/description/auto-classify flag wholesale.
 * Unlike `setCategoryCollapsed` (a view setting), this DOES bump
 * `updated_at` — name/description/active are category content. Editing
 * later never retroactively touches existing session assignments: this
 * function only writes to `categories`.
 *
 * A name/description change invalidates the cached embedding (nulled here,
 * not recomputed inline) — this stays instant/offline-capable; the next
 * classification that consults this category lazily recomputes it (see
 * `getCategoriesNeedingEmbedding`).
 *
 * Activating auto-classify (`active: true`) is rejected once
 * `MAX_ACTIVE_CLASSIFY_CATEGORIES` other categories already have it active —
 * bounds how many cached vectors one classification ever compares against.
 * The GUI mirrors this cap so the common case never reaches it.
 */
export function setCategoryContent(id: string, content: CategoryContentInput): Category | null {
  const db = getDb();
  const existing = getCategory(id);
  if (!existing) throw new Error(`setCategoryContent: unknown category id '${id}'`);
  if (content.active) {
    const activeCount = (
      db.prepare('SELECT COUNT(*) AS n FROM categories WHERE auto_classify_active = 1 AND id != ?').get(id) as {
        n: number;
      }
    ).n;
    if (activeCount >= MAX_ACTIVE_CLASSIFY_CATEGORIES) {
      throw new Error(`setCategoryContent: maximum of ${MAX_ACTIVE_CLASSIFY_CATEGORIES} auto-classify categories already reached`);
    }
  }
  const name = content.name.trim();
  const description = content.description.trim();
  const contentChanged = name !== existing.name || description !== existing.description;
  if (contentChanged) {
    db.prepare(
      'UPDATE categories SET name = ?, description = ?, auto_classify_active = ?, embedding = NULL, embedding_model = NULL, embedding_count = 0, updated_at = ? WHERE id = ?',
    ).run(name, description, content.active ? 1 : 0, Date.now(), id);
  } else {
    db.prepare('UPDATE categories SET auto_classify_active = ?, updated_at = ? WHERE id = ?').run(
      content.active ? 1 : 0,
      Date.now(),
      id,
    );
  }
  return getCategory(id);
}

/**
 * Active categories whose cached embedding is missing or was computed with a
 * different embedding SOURCE than `model` (a `"local:<modelId>"`/
 * `"api:<modelId>"` string — mismatch covers both "switched local model" and
 * "switched Local↔API provider", they're the same kind of invalidation: a
 * different vector space) — the set the caller must (re)embed before
 * classifying against them. Ordered `sort_order ASC, id ASC` (today's
 * category priority order).
 */
export function getCategoriesNeedingEmbedding(model: string): Category[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM categories
       WHERE auto_classify_active = 1 AND (embedding IS NULL OR embedding_model IS NULL OR embedding_model != ?)
       ORDER BY sort_order ASC, id ASC`,
    )
    .all(model) as CategoryRow[];
  return rows.map(rowToCategory);
}

/**
 * A category's currently-assigned sessions' first user/assistant message
 * text — same shape/query pattern as `getUnassignedSessionsForClassification`,
 * filtered by `category_id = ?` instead of `IS NULL`. Used to REBUILD a
 * centroid from real content (see `rebuildCategoryCentroid`) rather than
 * just re-embedding the seed — a category with real assigned sessions loses
 * that signal if a content/model/provider change only touched the seed.
 */
/**
 * `limit` (default `CATEGORY_CENTROID_REBUILD_MEMBER_LIMIT`) caps this to
 * the `limit` MOST-RECENTLY-ACTIVE members (by last message timestamp,
 * falling back to `created_at` for a session with no messages), not every
 * member ever assigned — a category can accumulate hundreds of sessions
 * over time, and a full rebuild re-embedding all of them would make
 * `ensureCategoryEmbeddings` scale with the category's whole history
 * instead of being a bounded, roughly-constant-time operation. Older
 * members already folded their contribution in once
 * (`foldSessionIntoCategoryCentroid`, at assignment time) and don't need to
 * be replayed just to re-anchor the centroid after a content/model edit.
 */
export function getCategoryMemberSessionTexts(
  categoryId: string,
  limit: number = CATEGORY_CENTROID_REBUILD_MEMBER_LIMIT,
): Array<{ userMsg: string; aiMsg: string }> {
  const db = getDb();
  // INNER join, deliberately not LEFT — a session with no messages yet has
  // nothing to embed, and (before this fix) could rank ahead of a real
  // member via a `created_at` fallback and crowd it out of the bounded
  // window, leaving an empty result despite real content existing.
  const sessionIds = (
    db
      .prepare(
        `
      SELECT s.id AS id
      FROM sessions s
      JOIN (SELECT session_id, MAX(created_at) AS last_activity FROM messages GROUP BY session_id) m
        ON m.session_id = s.id
      WHERE s.category_id = ?
      ORDER BY m.last_activity DESC
      LIMIT ?
    `,
      )
      .all(categoryId, limit) as Array<{ id: string }>
  ).map((r) => r.id);
  const userStmt = db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY created_at ASC LIMIT 1",
  );
  const aiStmt = db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at ASC LIMIT 1",
  );
  return sessionIds
    .map((id) => ({
      userMsg: (userStmt.get(id) as { content: string } | undefined)?.content ?? '',
      aiMsg: (aiStmt.get(id) as { content: string } | undefined)?.content ?? '',
    }))
    .filter((t) => t.userMsg !== '' || t.aiMsg !== '');
}

/**
 * Rebuilds a category's centroid from scratch: the seed (name+description)
 * embedding plus every currently-real member embedding, summed (raw, not
 * normalized — see `sumVectors`). `embedding_count` becomes `members.length
 * + 1` (seed always counts as one). This is the ONE recompute path for every
 * invalidation trigger — a brand-new category (0 members, degenerates to
 * just the seed, identical to the old single-seed behavior), an edited
 * name/description, or a switched model/provider all funnel through this
 * same function, so there is no separate "bare re-seed" path that would
 * silently drop real members' contribution to the centroid.
 */
export function rebuildCategoryCentroid(categoryId: string, seedEmbedding: Float32Array, memberEmbeddings: Float32Array[], model: string): void {
  const db = getDb();
  const sum = sumVectors([seedEmbedding, ...memberEmbeddings]);
  db.prepare('UPDATE categories SET embedding = ?, embedding_model = ?, embedding_count = ? WHERE id = ?').run(
    encodeEmbedding(sum),
    model,
    memberEmbeddings.length + 1,
    categoryId,
  );
}

/**
 * Folds ONE more session's embedding into a category's running sum
 * (`sum += sessionVec`), incrementing `embedding_count`. Called right after
 * a session is assigned to a category — auto (`commitAutoClassification(s)`)
 * or manual (`session:setCategory`, moving IN) — so real content keeps
 * strengthening the centroid over time. The exact inverse of
 * `unfoldSessionFromCategoryCentroid`. A no-op if the category has no
 * embedding yet (nothing to fold into — the next classification's
 * `ensureCategoryEmbeddings` will seed it via `rebuildCategoryCentroid`
 * instead).
 */
export function foldSessionIntoCategoryCentroid(categoryId: string, sessionVector: Float32Array): void {
  const db = getDb();
  const row = db.prepare('SELECT embedding, embedding_count FROM categories WHERE id = ?').get(categoryId) as
    | { embedding: Buffer | null; embedding_count: number }
    | undefined;
  const existing = row ? decodeEmbedding(row.embedding) : null;
  if (!row || !existing) return;
  const summed = new Float32Array(existing.length);
  for (let i = 0; i < existing.length; i++) summed[i] = existing[i] + sessionVector[i];
  db.prepare('UPDATE categories SET embedding = ?, embedding_count = ? WHERE id = ?').run(
    encodeEmbedding(summed),
    row.embedding_count + 1,
    categoryId,
  );
}

/**
 * The exact inverse of `foldSessionIntoCategoryCentroid` — subtracts a
 * session's embedding back out of a category's running sum
 * (`sum -= sessionVec`), decrementing `embedding_count`. Called when a
 * session leaves a category it was previously assigned to (`session:setCategory`
 * moving it OUT — to another category or to top level), so a category's
 * centroid doesn't keep carrying the influence of content that's no longer
 * actually in it. Exact (not approximate) specifically because `embedding`
 * stores the raw sum, not a normalized centroid — subtraction undoes the
 * earlier addition bit-for-bit (modulo float rounding). A no-op when there's
 * nothing real to remove: no cached embedding yet, or `embedding_count <= 1`
 * (only the seed remains — the seed itself is never removed through this
 * path, only via `rebuildCategoryCentroid` on a content edit).
 */
export function unfoldSessionFromCategoryCentroid(categoryId: string, sessionVector: Float32Array): void {
  const db = getDb();
  const row = db.prepare('SELECT embedding, embedding_count FROM categories WHERE id = ?').get(categoryId) as
    | { embedding: Buffer | null; embedding_count: number }
    | undefined;
  const existing = row ? decodeEmbedding(row.embedding) : null;
  if (!row || !existing || row.embedding_count <= 1) return;
  const subtracted = new Float32Array(existing.length);
  for (let i = 0; i < existing.length; i++) subtracted[i] = existing[i] - sessionVector[i];
  db.prepare('UPDATE categories SET embedding = ?, embedding_count = ? WHERE id = ?').run(
    encodeEmbedding(subtracted),
    row.embedding_count - 1,
    categoryId,
  );
}

/**
 * Active categories with a usable (non-stale) cached embedding, ready for
 * `embeddingClassifier.ts`'s `pickBestCategory` — normalized here, at READ
 * time, since `categories.embedding` stores the raw running sum (see
 * `sumVectors`), not a pre-normalized centroid. Callers must first ensure
 * `getCategoriesNeedingEmbedding` is empty for the model in use, or this may
 * omit a category whose embedding hasn't been computed yet.
 */
export function getActiveClassifiableCategories(): ClassifiableCategory[] {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT id, embedding FROM categories WHERE auto_classify_active = 1 AND embedding IS NOT NULL ORDER BY sort_order ASC, id ASC',
    )
    .all() as Array<{ id: string; embedding: Buffer }>;
  return rows
    .map((r) => ({ id: r.id, embedding: decodeEmbedding(r.embedding) }))
    .filter((c): c is ClassifiableCategory => c.embedding !== null)
    .map((c) => ({ id: c.id, embedding: normalizeVector(c.embedding) }));
}

/**
 * One session's first user/assistant message text — same shape as
 * `getCategoryMemberSessionTexts`' per-session lookup, for exactly one
 * session id. Used by `session:setCategory`'s fold/unfold-on-move logic
 * (`ipc/sessions.ts`), which has only a session id, not a whole category's
 * membership, to re-embed. Returns `null` when the session has no messages
 * yet (nothing to embed — the move still happens, just doesn't touch any
 * centroid).
 */
export function getSessionFirstExchangeText(sessionId: string): { userMsg: string; aiMsg: string } | null {
  const db = getDb();
  const userStmt = db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY created_at ASC LIMIT 1",
  );
  const aiStmt = db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at ASC LIMIT 1",
  );
  const userMsg = (userStmt.get(sessionId) as { content: string } | undefined)?.content ?? '';
  const aiMsg = (aiStmt.get(sessionId) as { content: string } | undefined)?.content ?? '';
  return userMsg === '' && aiMsg === '' ? null : { userMsg, aiMsg };
}

/**
 * The one fully-synchronous commit step for embedding classification — no
 * `await` anywhere in this function, which is what keeps the check-then-set
 * race-free: better-sqlite3 is synchronous and the Electron main process is
 * single-threaded, so nothing can interleave between the guard SELECT and
 * the assignment UPDATE within one call. The (slow, network-bound) embedding
 * work all happens BEFORE this is ever called — this function only
 * re-validates and writes. Never introduce an `await` in the middle of this
 * function; that would reopen the exact race this synchronous design
 * prevents.
 *
 * Returns the assigned category id, or `null` if the session was already
 * categorized by the time this runs (a manual move, or a concurrent call,
 * beat it) — never overrides an existing assignment.
 */
export function commitAutoClassification(sessionId: string, categoryId: string): string | null {
  const db = getDb();
  const session = db.prepare('SELECT category_id FROM sessions WHERE id = ?').get(sessionId) as
    | { category_id: string | null }
    | undefined;
  if (!session || session.category_id !== null) return null;
  setSessionCategory(sessionId, categoryId, 'start');
  return categoryId;
}

/**
 * Bulk variant of `commitAutoClassification` — one transaction for the whole
 * batch (no `await` inside the loop). Returns the `sessionId`s actually
 * assigned (excludes any that lost the race to a manual move) — the caller
 * needs the list, not just a count, to know which sessions' embeddings to
 * fold into their category's centroid afterward.
 */
export function commitAutoClassifications(assignments: Array<{ sessionId: string; categoryId: string }>): string[] {
  const db = getDb();
  const assignedIds: string[] = [];
  db.exec('BEGIN');
  try {
    for (const a of assignments) {
      if (commitAutoClassification(a.sessionId, a.categoryId)) assignedIds.push(a.sessionId);
    }
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');
  return assignedIds;
}

/**
 * Currently-unassigned sessions with their first user/assistant message
 * text, for bulk classification (`categor:classifyUnassigned`). `limit`,
 * when given, caps how many sessions this call examines — used by the
 * renderer to drive a confirmed bulk-run through repeated smaller calls so
 * it can report progress (see `CATEGORY_CLASSIFY_APPLY_BATCH_SIZE`). Rows
 * are fetched oldest-activity-first (last message timestamp, NOT
 * `sessions.updated_at` — that's only touched by rename/create and would
 * misrank a renamed-but-stale session above an active one — falling back to
 * `created_at` for a session with no messages yet), mirroring the ordering
 * `commitAutoClassification`'s `'start'` placement relies on to land the
 * newest-inserted session at the very front.
 */
export function getUnassignedSessionsForClassification(
  limit?: number,
): Array<{ id: string; userMsg: string; aiMsg: string }> {
  const db = getDb();
  const limitClause = typeof limit === 'number' ? 'LIMIT @limit' : '';
  const rows = db
    .prepare(
      `
      SELECT s.id AS id
      FROM sessions s
      LEFT JOIN (SELECT session_id, MAX(created_at) AS last_activity FROM messages GROUP BY session_id) m
        ON m.session_id = s.id
      WHERE s.category_id IS NULL
      ORDER BY COALESCE(m.last_activity, s.created_at) ASC
      ${limitClause}
    `,
    )
    .all(typeof limit === 'number' ? { limit } : {}) as Array<{ id: string }>;

  const userStmt = db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY created_at ASC LIMIT 1",
  );
  const aiStmt = db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at ASC LIMIT 1",
  );
  return rows.map(({ id }) => ({
    id,
    userMsg: (userStmt.get(id) as { content: string } | undefined)?.content ?? '',
    aiMsg: (aiStmt.get(id) as { content: string } | undefined)?.content ?? '',
  }));
}

/**
 * Assigns a session to a category (`null` = top level) and returns the
 * refreshed session. Exactly one category per session — the single-column
 * UPDATE clears the previous assignment by construction. Deliberately no
 * `updated_at` bump: assignment is not activity. `sort_order` is a single
 * flat counter across ALL sessions (matches `createSession`/
 * `reorderSessions`/`getAllSessions`'s `ORDER BY sort_order`), so the moved
 * session is placed at the global MAX + 1 or MIN - 1 — never scoped to the
 * destination category, or it can collide with an unrelated session that
 * already holds that same per-category-relative value.
 *
 * `position` (default `'end'`) controls where within the destination list —
 * top-level or the category — the session lands:
 * - `'end'`: the manual/menu "Move to category" path — appended after
 *   everything else, matching how it has always behaved.
 * - `'start'`: the embedding auto-classification path (`commitAutoClassification`,
 *   `commitAutoClassifications`) — placed first, the same MIN - 1
 *   convention `createSession` already uses for a brand-new session, so a
 *   session the user is newly seeing land in this category surfaces at the
 *   top rather than getting buried under existing ones.
 */
export function setSessionCategory(
  sessionId: string,
  categoryId: string | null,
  position: 'start' | 'end' = 'end',
): Session {
  const db = getDb();
  const sessionRow = db.prepare('SELECT id FROM sessions WHERE id = ?').get(sessionId);
  if (!sessionRow) throw new Error(`setSessionCategory: unknown session id '${sessionId}'`);
  if (categoryId !== null) {
    const catRow = db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId);
    if (!catRow) throw new Error(`setSessionCategory: unknown category id '${categoryId}'`);
  }
  const orderRow =
    position === 'start'
      ? (db.prepare('SELECT COALESCE(MIN(sort_order), 1) - 1 AS so FROM sessions').get() as { so: number })
      : (db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS so FROM sessions').get() as { so: number });
  db.prepare('UPDATE sessions SET category_id = ?, sort_order = ? WHERE id = ?').run(categoryId, orderRow.so, sessionId);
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

/** Builds the `mcp_servers.config_json` value — the connection body only (name/type/enabled are separate columns). */
const buildConfigJson = (input: NewMcpServerInput): string => {
  const config: ParsedMcpServerConfig = {
    type: input.type,
    command: input.command,
    args: input.args,
    url: input.url,
    headers: input.headers,
    env: input.env,
    apiKey: input.apiKey,
    allowAttachments: input.allowAttachments,
    maxToolCalls: normalizeMaxToolCalls(input.maxToolCalls),
    timeout: input.timeout,
  };
  return JSON.stringify(serializeMcpServerConfig(config));
};

export function addMcpServer(input: NewMcpServerInput): McpServer {
  const now = Date.now();
  const id = crypto.randomUUID();
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO mcp_servers (id, name, type, enabled, config_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(id, input.name, input.type, input.enabled ? 1 : 0, buildConfigJson(input), now, now);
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
    SET name = ?, type = ?, enabled = ?, config_json = ?, updated_at = ?
    WHERE id = ?
  `);
  stmt.run(input.name, input.type, input.enabled ? 1 : 0, buildConfigJson(input), now, id);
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
