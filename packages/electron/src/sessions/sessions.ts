import { getDb } from '../db/db.js';
import { withTransaction } from '../db/transaction.js';
import type { Session } from '../types.js';
import type { ForkSessionParams } from './sessions.types.js';
import { createSession, getSession, deleteSessionRow } from './sessions.data.js';
import { deleteFtsForSession, getMessageIdsFromAnchor, copyMessageWithFts, copyAttachmentsForMessage } from '../messages/messages.js';

/**
 * Entry point — the only file outside `sessions/` anything may import for
 * sessions logic. `deleteSession`/`forkSession` (this module's primary
 * lifecycle operations) are implemented directly here; `moveSessionToCategory`
 * is a much heavier, differently-shaped concern (pulls in `embeddings/` and
 * `classification/`), kept in a private sibling and re-exported below.
 */

/**
 * Deletes a session and its messages/attachments (FK `ON DELETE CASCADE`).
 * `messages_fts` has no FK to `messages`/`sessions`, so it is cleared
 * explicitly in the same transaction — the one place in this call chain
 * that opens one.
 */
export const deleteSession = (id: string): void => {
  withTransaction(getDb(), () => {
    deleteFtsForSession(id);
    deleteSessionRow(id);
  });
};

/**
 * Copies a range of one session's messages (and their attachments) into a
 * brand-new session — the shared primitive behind "Fork" (prefix: start..
 * anchor, inclusive) and "Split" (suffix: anchor..end, inclusive).
 *
 * Deliberately does NOT call `addMessage()`/`addAttachment()`: those hardcode
 * `created_at: Date.now()` (or, for attachments, only write 6 of the 8
 * columns) — a fork must preserve the ORIGINAL timestamps/model/tool_calls
 * and every attachment column, or the copy silently loses data.
 * `messages.ts`'s `copyMessageWithFts`/`copyAttachmentsForMessage` are
 * structural `INSERT ... SELECT ... WHERE id = ?` copies that carry over
 * whatever the source row actually holds, so they can't drift from
 * `addMessage`'s column list the way a hand-typed re-insert could.
 */
export const forkSession = (params: ForkSessionParams): Session => {
  const db = getDb();
  const source = getSession(params.sourceSessionId);
  if (!source) throw new Error(`forkSession: source session '${params.sourceSessionId}' not found`);

  const anchorRow = db
    .prepare('SELECT rowid AS rid FROM messages WHERE id = ? AND session_id = ?')
    .get(params.anchorMessageId, params.sourceSessionId) as { rid: number } | undefined;
  if (!anchorRow) {
    throw new Error(`forkSession: anchor message '${params.anchorMessageId}' not in session '${params.sourceSessionId}'`);
  }

  return withTransaction(db, () => {
    // createSession() issues no transaction of its own, so it enlists in
    // this one and its sort_order/categoryId behavior applies verbatim.
    const newSession = createSession({
      id: params.newSessionId,
      name: params.newName,
      model: source.model,
      systemPrompt: source.systemPrompt,
    });

    const rows = getMessageIdsFromAnchor(params.sourceSessionId, anchorRow.rid, params.mode);
    for (const { id: oldMessageId, role } of rows) {
      const newMessageId = crypto.randomUUID();
      copyMessageWithFts(oldMessageId, newSession.id, newMessageId, role);
      copyAttachmentsForMessage(oldMessageId, newMessageId);
    }

    return newSession;
  });
};

export { createSession, renameSession, getSession, getAllSessions, reorderSessions, getSessionIdsByCategory } from './sessions.data.js';
export { moveSessionToCategory } from './sessions.category.js';
export { generateSessionTitle } from './sessions.titling.js';
