import { defineEvents } from '@lrd-chat/shared/ipc';
import { mimeFromFilename } from '@lrd-chat/shared/constants';
import type { AttachmentMeta, FileData, Message } from '../types.js';
import { notifier } from '../notify/notify.js';
import {
  getMessages,
  addMessage,
  deleteMessagesFrom,
  addAttachment,
  getFile,
  searchSessionsByContent,
  getSessionIdForMessage,
} from './messages.data.js';

/**
 * Entry point — the only file outside `messages/` anything may import for
 * messages logic. `addAttachmentFromFile` (this module's one real piece of
 * orchestration — resolving the stored MIME type and shaping the IPC
 * response) is implemented directly here; everything else is pure CRUD,
 * re-exported from `messages.data.ts` below.
 */

/**
 * Saves an uploaded file as a message attachment. The renderer's `File.type`
 * is only a convenience for the immediate UI — `mimeFromFilename`'s
 * extension map is the authority for what gets stored. Returns the trimmed
 * metadata shape the renderer needs, not the full stored row.
 */
export const addAttachmentFromFile = (messageId: string, fileData: FileData): AttachmentMeta => {
  const saved = addAttachment({
    id: crypto.randomUUID(),
    messageId,
    filename: fileData.name,
    mimeType: mimeFromFilename(fileData.name, fileData.mimeType),
    data: fileData.data,
  });
  return {
    id: saved.id,
    messageId: saved.messageId,
    filename: saved.filename,
    mimeType: saved.mimeType,
    size: saved.size,
  };
};

/**
 * Channel handlers for `MESSAGE_EVENTS`/`MESSAGE_FILE_EVENTS`/`MESSAGE_SESSION_EVENTS`, one per channel. The user-facing `Failed to <context>: …` text
 * is declared as each entry's `errorContext` and applied by the registry's `wrapIpc` (which also
 * logs the original error with its stack); a direct/internal caller of the real function still
 * sees the plain error.
 */
const getMessagesChannel = (sessionId: string): Message[] => {
  return getMessages(sessionId);
};

/**
 * `messages:add`'s channel handler — `addMessage` itself is a pure persistence primitive, no
 * categorization policy here. Embedding classification is triggered from the renderer's
 * `turns/turns.post.ts` (after a successful turn), at the same "turn done" moment as session
 * titling, not from this per-message boundary — it needs the whole first exchange (first user
 * message + first assistant reply), not one message at a time, and the embedding call itself is
 * too slow to run inline here.
 */
const addMessageChannel = (message: Omit<Message, 'createdAt'>): Message => {
  const saved = addMessage(message);
  notifier.notifyChanged('messages', saved.sessionId);
  return saved;
};

const deleteMessagesFromChannel = (sessionId: string, anchorMessageId: string): void => {
  deleteMessagesFrom(sessionId, anchorMessageId);
  notifier.notifyChanged('messages', sessionId);
};

const addAttachmentFromFileChannel = (messageId: string, fileData: FileData): AttachmentMeta => {
  const meta = addAttachmentFromFile(messageId, fileData);
  // The attachment changes what `getMessages` returns for its message's
  // session (the metadata is joined on the read) — broadcast that session.
  const sessionId = getSessionIdForMessage(messageId);
  if (sessionId) notifier.notifyChanged('messages', sessionId);
  return meta;
};

const getFileChannel = (attachmentId: string): { data: Uint8Array; mime: string } | null => {
  return getFile(attachmentId);
};

const searchSessionsByContentChannel = (rawQuery: string): ReturnType<typeof searchSessionsByContent> => {
  return searchSessionsByContent(rawQuery);
};

export const MESSAGE_EVENTS = defineEvents([
  { channel: 'messages:get', handler: getMessagesChannel, errorContext: 'get messages' },
  { channel: 'messages:add', handler: addMessageChannel, errorContext: 'add message' },
  { channel: 'messages:deleteFrom', handler: deleteMessagesFromChannel, errorContext: 'delete messages' },
]);

/** `files:*` channels whose real implementer is this module, not `files/files.ts` — see `ipc/ipc.registry.ts`. */
export const MESSAGE_FILE_EVENTS = defineEvents([
  { channel: 'files:addAttachment', handler: addAttachmentFromFileChannel, errorContext: 'add attachment' },
  { channel: 'files:getFile', handler: getFileChannel, errorContext: 'get file' },
]);

/** `session:search`'s real implementer is this module, not `sessions/sessions.ts` — see `ipc/ipc.registry.ts`. */
export const MESSAGE_SESSION_EVENTS = defineEvents([
  { channel: 'session:search', handler: searchSessionsByContentChannel, errorContext: 'search sessions' },
]);

export { recoverInterruptedGenerations, STOPPED_MARKER } from './messages.recovery.js';

export {
  getMessages,
  addMessage,
  deleteMessagesFrom,
  addAttachment,
  getAttachmentForPrepare,
  setAttachmentExtraction,
  getFile,
  searchSessionsByContent,
  getFirstExchangeText,
  getFirstExchangeTextBatch,
  deleteFtsForSession,
  getMessageIdsFromAnchor,
  copyMessageWithFts,
  copyAttachmentsForMessage,
} from './messages.data.js';
