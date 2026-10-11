import { defineEvents } from '@lrd-chat/shared/ipc';
import { getDb } from '../db/db.js';
import { withTransaction } from '../db/transaction.js';
import type { Session } from '../types.js';
import type { ForkSessionParams } from './sessions.types.js';
import {
  createSession,
  getSession,
  deleteSessionRow,
  renameSession,
  getAllSessions,
  reorderSessions,
  getMessageRowIdInSession,
} from './sessions.data.js';
import { moveSessionToCategory } from './sessions.category.js';
import { notifier } from '../notify/notify.js';
import { generateSessionTitle } from './sessions.titling.js';
import { deleteFtsForSession, getMessageIdsFromAnchor, copyMessageWithFts, copyAttachmentsForMessage } from '../messages/messages.js';

/**
 * Entry point — the only file outside `sessions/` anything may import for
 * sessions logic. `deleteSession`/`forkSession` (this module's primary
 * lifecycle operations) are implemented directly here; `moveSessionToCategory`
 * is a much heavier, differently-shaped concern (pulls in `embeddings/` and
 * `classification/`), kept in a private sibling and re-exported below.
 * `createSessionFromInput`/`forkSessionFromInput` adapt `session:create`'s/
 * `session:fork`'s positional IPC args to this module's object-shaped inputs
 * — moved here from `ipc/` so the id generation lives next to the function
 * that needs it. `SESSION_EVENTS` is this module's own IPC channel/handler
 * list, registered by `ipc/ipc.registry.ts`.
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
  const source = getSession(params.sourceSessionId);
  if (!source) throw new Error(`forkSession: source session '${params.sourceSessionId}' not found`);

  const anchorRowId = getMessageRowIdInSession(params.anchorMessageId, params.sourceSessionId);
  if (anchorRowId === null) {
    throw new Error(`forkSession: anchor message '${params.anchorMessageId}' not in session '${params.sourceSessionId}'`);
  }

  return withTransaction(getDb(), () => {
    // createSession() issues no transaction of its own, so it enlists in
    // this one and its sort_order/categoryId behavior applies verbatim.
    const newSession = createSession({
      id: params.newSessionId,
      name: params.newName,
      model: source.model,
      systemPrompt: source.systemPrompt,
    });

    const rows = getMessageIdsFromAnchor(params.sourceSessionId, anchorRowId, params.mode);
    for (const { id: oldMessageId, role } of rows) {
      const newMessageId = crypto.randomUUID();
      copyMessageWithFts(oldMessageId, newSession.id, newMessageId, role);
      copyAttachmentsForMessage(oldMessageId, newMessageId);
    }

    return newSession;
  });
};

export { createSession, renameSession, getSession, getAllSessions, reorderSessions, getSessionIdsByCategory } from './sessions.data.js';
export { moveSessionToCategory };
export { generateSessionTitle };

/** `ai:generateTitle`'s real implementer is this module, not `ai/ai.ts` — see `ipc/ipc.registry.ts`. */
export const SESSION_AI_EVENTS = defineEvents([
  { channel: 'ai:generateTitle', handler: generateSessionTitle },
]);

/** `session:create`'s positional (name, model, systemPrompt) shape → `createSession`'s object input, with a generated id. */
export const createSessionFromInput = (name: string, model: string, systemPrompt?: string): Session =>
  createSession({ id: crypto.randomUUID(), name, model, systemPrompt: systemPrompt || '' });

/** `session:fork`'s positional shape → `forkSession`'s `ForkSessionParams`, with a generated id for the new session. */
export const forkSessionFromInput = (
  sourceSessionId: string,
  anchorMessageId: string,
  mode: 'prefix' | 'suffix',
  newName: string,
): Session => forkSession({ sourceSessionId, anchorMessageId, mode, newSessionId: crypto.randomUUID(), newName });

/**
 * Channel handlers for `SESSION_EVENTS`, one per channel — each wraps its real function with the
 * exact `Failed to X: ${error}` context the IPC layer used to add. Kept separate from the real
 * functions (not folded into them) so a direct/internal caller still sees the plain error — only
 * the IPC-facing path adds this generic safety-net context for whatever failure mode a function
 * doesn't already name itself.
 */
const createSessionChannel = (name: string, model: string, systemPrompt?: string): Session => {
  try {
    const session = createSessionFromInput(name, model, systemPrompt);
    notifier.notifyChanged('sessions');
    return session;
  } catch (error) {
    throw new Error(`Failed to create session: ${error}`);
  }
};

const forkSessionChannel = (
  sourceSessionId: string,
  anchorMessageId: string,
  mode: 'prefix' | 'suffix',
  newName: string,
): Session => {
  try {
    const session = forkSessionFromInput(sourceSessionId, anchorMessageId, mode, newName);
    notifier.notifyChanged('sessions');
    return session;
  } catch (error) {
    throw new Error(`Failed to fork session: ${error}`);
  }
};

const deleteSessionChannel = (id: string): void => {
  try {
    deleteSession(id);
    notifier.notifyChanged('sessions');
  } catch (error) {
    throw new Error(`Failed to delete session: ${error}`);
  }
};

const renameSessionChannel = (id: string, name: string): void => {
  try {
    renameSession(id, name);
    notifier.notifyChanged('sessions');
  } catch (error) {
    throw new Error(`Failed to rename session: ${error}`);
  }
};

const getSessionChannel = (id: string): Session | null => {
  try {
    return getSession(id);
  } catch (error) {
    throw new Error(`Failed to get session: ${error}`);
  }
};

const getAllSessionsChannel = (): Session[] => {
  try {
    return getAllSessions();
  } catch (error) {
    throw new Error(`Failed to get all sessions: ${error}`);
  }
};

const reorderSessionsChannel = (orderedIds: string[]): void => {
  try {
    reorderSessions(orderedIds);
    notifier.notifyChanged('sessions');
  } catch (error) {
    throw new Error(`Failed to reorder sessions: ${error}`);
  }
};

const setSessionCategoryChannel = (
  sessionId: string,
  categoryId: string | null,
): Session => {
  try {
    const session = moveSessionToCategory(sessionId, categoryId);
    notifier.notifyChanged('sessions');
    return session;
  } catch (error) {
    throw new Error(`Failed to set session category: ${error}`);
  }
};

export const SESSION_EVENTS = defineEvents([
  { channel: 'session:create', handler: createSessionChannel },
  { channel: 'session:fork', handler: forkSessionChannel },
  { channel: 'session:delete', handler: deleteSessionChannel },
  { channel: 'session:rename', handler: renameSessionChannel },
  { channel: 'session:get', handler: getSessionChannel },
  { channel: 'session:getAll', handler: getAllSessionsChannel },
  { channel: 'session:reorder', handler: reorderSessionsChannel },
  { channel: 'session:setCategory', handler: setSessionCategoryChannel },
]);
