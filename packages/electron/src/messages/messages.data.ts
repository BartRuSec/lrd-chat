import { getDb } from '../db/db.js';
import type { Message, MessageToolCall, Attachment, AttachmentMeta, SessionSearchHit } from '../types.js';
import type { MessageRow, AttachmentMetaRow } from './messages.types.js';
import { searchChatContent } from './messages.search.data.js';

/**
 * Entry point — persistence for the `messages`/`messages_fts`/`attachments`
 * tables. The only file outside this module anyone (including
 * `classification/`'s documented exception) may import for messages
 * persistence. Search-engine plumbing lives in the private
 * `messages.search.data.ts`, used only by this file's `searchSessionsByContent`.
 */

const rowToMessage = (row: MessageRow): Message => {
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
};

export const addMessage = (message: Omit<Message, 'createdAt'>): Message => {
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
};

/**
 * Chat content search (all sessions, user/assistant messages only) — the
 * backing query for the `session:search` IPC channel.
 */
export const searchSessionsByContent = (rawQuery: string): SessionSearchHit[] => {
  return searchChatContent(getDb(), rawQuery);
};

/**
 * Session ids whose LAST persisted message (by `rowid`, the stable insertion
 * order — same convention `getMessages` reads in) is a `user` message, i.e.
 * the process died mid-generation. The startup recovery (`messages.recovery.ts`)
 * marks exactly these with a system marker; a second run finds nothing (the
 * last row is then `system`), which is what makes recovery idempotent.
 */
export const findInterruptedSessionIds = (): string[] => {
  const rows = getDb()
    .prepare(
      `SELECT m.session_id FROM messages m
       WHERE m.role = 'user'
         AND m.rowid = (SELECT MAX(rowid) FROM messages x WHERE x.session_id = m.session_id)`,
    )
    .all() as Array<{ session_id: string }>;
  return rows.map((r) => r.session_id);
};

/**
 * The session that owns a message — null when the message is gone. Lets a
 * message-anchored write (an attachment) broadcast its owning session's
 * `data:changed` without the caller having to hold the session id.
 */
export const getSessionIdForMessage = (messageId: string): string | null => {
  const row = getDb()
    .prepare('SELECT session_id FROM messages WHERE id = ?')
    .get(messageId) as { session_id: string } | undefined;
  return row?.session_id ?? null;
};

export const getMessages = (sessionId: string): Message[] => {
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
};

/**
 * Deletes one message and every message after it in the same session
 * (by `rowid`, the stable insertion order — same anchor convention as
 * `sessions.ts`'s `forkSession` `'suffix'` mode), in place. Backs the
 * "revert" action: unlike `forkSession`, this mutates the session instead
 * of copying it.
 *
 * `messages_fts` has no FK to `messages` (same reason session deletion
 * clears it explicitly), so it is deleted first, within the same explicit
 * BEGIN/COMMIT used elsewhere in this package for the node:sqlite test shim
 * (no `.transaction()` method).
 */
export const deleteMessagesFrom = (sessionId: string, anchorMessageId: string): void => {
  const db = getDb();
  const anchorRow = db
    .prepare('SELECT rowid AS rid FROM messages WHERE id = ? AND session_id = ?')
    .get(anchorMessageId, sessionId) as { rid: number } | undefined;
  if (!anchorRow) {
    throw new Error(`deleteMessagesFrom: anchor message '${anchorMessageId}' not in session '${sessionId}'`);
  }
  db.exec('BEGIN');
  try {
    db.prepare(
      'DELETE FROM messages_fts WHERE session_id = ? AND message_id IN (SELECT id FROM messages WHERE session_id = ? AND rowid >= ?)',
    ).run(sessionId, sessionId, anchorRow.rid);
    db.prepare('DELETE FROM messages WHERE session_id = ? AND rowid >= ?').run(sessionId, anchorRow.rid);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');
};

export const addAttachment = (attachment: Omit<Attachment, 'size'>): Attachment => {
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
};

/**
 * Everything `files:prepare` needs about one attachment: the bytes (to
 * materialize a path when the original file is gone) plus any cached
 * extraction. Deliberately NOT part of `getMessages` — that row set crosses
 * IPC for the whole session on every load.
 */
export const getAttachmentForPrepare = (
  attachmentId: string,
): (Attachment & { extractedText?: string; extractedBy?: string }) | null => {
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
};

/**
 * Caches the FULL extracted text; the per-request character cap is applied at
 * composition time, so raising it later does not invalidate the cache.
 */
export const setAttachmentExtraction = (attachmentId: string, text: string, by: string): void => {
  const db = getDb();
  db.prepare('UPDATE attachments SET extracted_text = ?, extracted_by = ? WHERE id = ?').run(
    text,
    by,
    attachmentId,
  );
};

export const getFile = (attachmentId: string): { data: Uint8Array; mime: string } | null => {
  const db = getDb();
  const stmt = db.prepare('SELECT data, mime_type FROM attachments WHERE id = ?');
  const row = stmt.get(attachmentId) as { data: Uint8Array; mime_type: string } | null;
  if (!row) return null;
  return { data: row.data, mime: row.mime_type };
};

/**
 * A session's first user message + first assistant reply — the text
 * classification embeds to represent a session. Consolidates four
 * near-identical implementations that existed across `classification/`
 * before this reorg (not yet switched over — see the backend reorg plan's
 * classification-cleanup phase). Same two-query shape as the originals,
 * ordered by `created_at ASC`, messages-table-only.
 */
export const getFirstExchangeText = (sessionId: string): { userMsg: string; aiMsg: string } | null => {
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
};

/** Batch form of `getFirstExchangeText` — same N-query shape (one pair of queries per id), not a new join. */
export const getFirstExchangeTextBatch = (
  sessionIds: string[],
): Map<string, { userMsg: string; aiMsg: string }> => {
  const result = new Map<string, { userMsg: string; aiMsg: string }>();
  for (const sessionId of sessionIds) {
    const exchange = getFirstExchangeText(sessionId);
    if (exchange) result.set(sessionId, exchange);
  }
  return result;
};

/**
 * Transaction-naive: deletes a session's FTS shadow rows only. Used by
 * `sessions.ts`'s `deleteSession`, which wraps this together with
 * `sessions.data.ts`'s `deleteSessionRow` in one transaction — `messages_fts`
 * has no FK to `messages`/`sessions`, so it must be cleared explicitly.
 */
export const deleteFtsForSession = (sessionId: string): void => {
  getDb().prepare('DELETE FROM messages_fts WHERE session_id = ?').run(sessionId);
};

/**
 * The message ids (+ role, for the FTS-skip-on-system decision) in one
 * session on one side of an anchor row, oldest first — the range `forkSession`
 * copies. `mode: 'prefix'` is `rowid <= anchor` (inclusive of and before the
 * anchor), `'suffix'` is `rowid >= anchor` (inclusive of and after it).
 */
export const getMessageIdsFromAnchor = (
  sessionId: string,
  anchorRowId: number,
  mode: 'prefix' | 'suffix',
): Array<{ id: string; role: string }> => {
  const rangeOp = mode === 'prefix' ? '<=' : '>=';
  return getDb()
    .prepare(`SELECT id, role FROM messages WHERE session_id = ? AND rowid ${rangeOp} ? ORDER BY rowid ASC`)
    .all(sessionId, anchorRowId) as Array<{ id: string; role: string }>;
};

/**
 * Transaction-naive: structurally copies one message row (`INSERT ... SELECT
 * ... WHERE id = ?`, preserving the original's content/model/created_at/
 * tool_calls exactly) into a new session under a new id, plus its FTS shadow
 * row unless it's a `system` message. Used only by `sessions.ts`'s
 * `forkSession`, inside its own transaction.
 */
export const copyMessageWithFts = (
  oldMessageId: string,
  newSessionId: string,
  newMessageId: string,
  role: string,
): void => {
  const db = getDb();
  db.prepare(`
    INSERT INTO messages (id, session_id, role, content, model, created_at, tool_calls)
    SELECT ?, ?, role, content, model, created_at, tool_calls FROM messages WHERE id = ?
  `).run(newMessageId, newSessionId, oldMessageId);
  if (role !== 'system') {
    db.prepare(`
      INSERT INTO messages_fts (message_id, session_id, role, content)
      SELECT ?, ?, role, content FROM messages WHERE id = ? AND role != 'system'
    `).run(newMessageId, newSessionId, oldMessageId);
  }
};

/**
 * Transaction-naive: structurally copies every attachment of one message to
 * a new message id, each under a fresh attachment id. Used only by
 * `sessions.ts`'s `forkSession`, inside its own transaction.
 */
export const copyAttachmentsForMessage = (oldMessageId: string, newMessageId: string): void => {
  const db = getDb();
  const attachmentIds = db.prepare('SELECT id FROM attachments WHERE message_id = ?').all(oldMessageId) as Array<{ id: string }>;
  const insertAttachment = db.prepare(`
    INSERT INTO attachments (id, message_id, filename, mime_type, data, size, extracted_text, extracted_by)
    SELECT ?, ?, filename, mime_type, data, size, extracted_text, extracted_by FROM attachments WHERE id = ?
  `);
  for (const { id: oldAttachmentId } of attachmentIds) {
    insertAttachment.run(crypto.randomUUID(), newMessageId, oldAttachmentId);
  }
};
