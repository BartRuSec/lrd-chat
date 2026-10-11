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
 * Channel handlers for `MESSAGE_EVENTS`/`MESSAGE_FILE_EVENTS`/`MESSAGE_SESSION_EVENTS`, one per
 * channel — each wraps its real function with the exact `Failed to X: ${error}` context the IPC
 * layer used to add. Kept separate from the real functions (not folded into them) so a
 * direct/internal caller still sees the plain error — only the IPC-facing path adds this generic
 * safety-net context for whatever failure mode a function doesn't already name itself.
 */
const getMessagesChannel = (sessionId: string): Message[] => {
  try {
    return getMessages(sessionId);
  } catch (error) {
    throw new Error(`Failed to get messages: ${error}`);
  }
};

/**
 * `messages:add`'s channel handler — `addMessage` itself is a pure persistence primitive, no
 * categorization policy here. Embedding classification is triggered from the renderer's
 * `finalizeTurn.ts` (`categor:classifySession`), at the same "turn done" moment as session
 * titling, not from this per-message boundary — it needs the whole first exchange (first user
 * message + first assistant reply), not one message at a time, and the embedding call itself is
 * too slow to run inline here.
 */
const addMessageChannel = (message: Omit<Message, 'createdAt'>): Message => {
  try {
    const saved = addMessage(message);
    notifier.notifyChanged('messages', saved.sessionId);
    return saved;
  } catch (error) {
    throw new Error(`Failed to add message: ${error}`);
  }
};

const deleteMessagesFromChannel = (sessionId: string, anchorMessageId: string): void => {
  try {
    deleteMessagesFrom(sessionId, anchorMessageId);
    notifier.notifyChanged('messages', sessionId);
  } catch (error) {
    throw new Error(`Failed to delete messages: ${error}`);
  }
};

const addAttachmentFromFileChannel = (messageId: string, fileData: FileData): AttachmentMeta => {
  try {
    const meta = addAttachmentFromFile(messageId, fileData);
    // The attachment changes what `getMessages` returns for its message's
    // session (the metadata is joined on the read) — broadcast that session.
    const sessionId = getSessionIdForMessage(messageId);
    if (sessionId) notifier.notifyChanged('messages', sessionId);
    return meta;
  } catch (error) {
    throw new Error(`Failed to add attachment: ${error}`);
  }
};

const getFileChannel = (attachmentId: string): { data: Uint8Array; mime: string } | null => {
  try {
    return getFile(attachmentId);
  } catch (error) {
    throw new Error(`Failed to get file: ${error}`);
  }
};

const searchSessionsByContentChannel = (rawQuery: string): ReturnType<typeof searchSessionsByContent> => {
  try {
    return searchSessionsByContent(rawQuery);
  } catch (error) {
    throw new Error(`Failed to search sessions: ${error}`);
  }
};

export const MESSAGE_EVENTS = defineEvents([
  { channel: 'messages:get', handler: getMessagesChannel },
  { channel: 'messages:add', handler: addMessageChannel },
  { channel: 'messages:deleteFrom', handler: deleteMessagesFromChannel },
]);

/** `files:*` channels whose real implementer is this module, not `files/files.ts` — see `ipc/ipc.registry.ts`. */
export const MESSAGE_FILE_EVENTS = defineEvents([
  { channel: 'files:addAttachment', handler: addAttachmentFromFileChannel },
  { channel: 'files:getFile', handler: getFileChannel },
]);

/** `session:search`'s real implementer is this module, not `sessions/sessions.ts` — see `ipc/ipc.registry.ts`. */
export const MESSAGE_SESSION_EVENTS = defineEvents([
  { channel: 'session:search', handler: searchSessionsByContentChannel },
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
