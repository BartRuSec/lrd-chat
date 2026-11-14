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
  setSessionPinnedRow,
  getMessageRowIdInSession,
} from './sessions.data.js';
import { moveSessionToCategory } from './sessions.category.js';
import { notifier } from '../notify/notify.js';
import { generateSessionTitle, generateHeuristicTitle } from './sessions.titling.js';
import { getMessages, deleteFtsForSession, getMessageIdsFromAnchor, copyMessageWithFts, copyAttachmentsForMessage } from '../messages/messages.js';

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
export { generateSessionTitle, generateHeuristicTitle };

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
 * Channel handlers for `SESSION_EVENTS`, one per channel. The user-facing `Failed to <context>: …` text
 * is declared as each entry's `errorContext` and applied by the registry's `wrapIpc` (which also
 * logs the original error with its stack); a direct/internal caller of the real function still
 * sees the plain error.
 */
const createSessionChannel = (name: string, model: string, systemPrompt?: string): Session => {
  const session = createSessionFromInput(name, model, systemPrompt);
  notifier.notifyChanged('sessions');
  return session;
};

const forkSessionChannel = (
  sourceSessionId: string,
  anchorMessageId: string,
  mode: 'prefix' | 'suffix',
  newName: string,
): Session => {
  const session = forkSessionFromInput(sourceSessionId, anchorMessageId, mode, newName);
  notifier.notifyChanged('sessions');
  return session;
};

const deleteSessionChannel = (id: string): void => {
  deleteSession(id);
  notifier.notifyChanged('sessions');
};

const renameSessionChannel = (id: string, name: string): void => {
  renameSession(id, name);
  notifier.notifyChanged('sessions');
};

const regenerateTitleChannel = async (id: string): Promise<string> => {
  const messages = getMessages(id);
  if (!messages.some((m) => m.role === 'user')) throw new Error('Session has no messages to title');
  const title = await generateSessionTitle({ messages, mode: 'full' });
  if (title.length < 2 || title === 'New Chat') throw new Error('The model did not return a usable title');
  renameSession(id, title);
  notifier.notifyChanged('sessions');
  return title;
};

const getSessionChannel = (id: string): Session | null => {
  return getSession(id);
};

const getAllSessionsChannel = (): Session[] => {
  return getAllSessions();
};

const reorderSessionsChannel = (orderedIds: string[]): void => {
  reorderSessions(orderedIds);
  notifier.notifyChanged('sessions');
};

const setSessionCategoryChannel = (
  sessionId: string,
  categoryId: string | null,
): Session => {
  const session = moveSessionToCategory(sessionId, categoryId);
  notifier.notifyChanged('sessions');
  return session;
};

const setSessionPinnedChannel = (sessionId: string, pinned: boolean): Session => {
  // Pinning takes the chat out of its category: go through the category move first so the
  // centroid fold/unfold bookkeeping runs.
  if (pinned && getSession(sessionId)?.categoryId) moveSessionToCategory(sessionId, null);
  const session = setSessionPinnedRow(sessionId, pinned);
  notifier.notifyChanged('sessions');
  return session;
};

export const SESSION_EVENTS = defineEvents([
  { channel: 'session:create', handler: createSessionChannel, errorContext: 'create session' },
  { channel: 'session:fork', handler: forkSessionChannel, errorContext: 'fork session' },
  { channel: 'session:delete', handler: deleteSessionChannel, errorContext: 'delete session' },
  { channel: 'session:rename', handler: renameSessionChannel, errorContext: 'rename session' },
  { channel: 'session:regenerateTitle', handler: regenerateTitleChannel, errorContext: 'regenerate session title' },
  { channel: 'session:get', handler: getSessionChannel, errorContext: 'get session' },
  { channel: 'session:getAll', handler: getAllSessionsChannel, errorContext: 'get all sessions' },
  { channel: 'session:reorder', handler: reorderSessionsChannel, errorContext: 'reorder sessions' },
  { channel: 'session:setCategory', handler: setSessionCategoryChannel, errorContext: 'set session category' },
  { channel: 'session:setPinned', handler: setSessionPinnedChannel, errorContext: 'pin session' },
]);
