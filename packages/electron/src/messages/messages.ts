/**
 * Entry point — the only file outside `messages/` anything may import for
 * messages logic. Pure re-export manifest today: no business rule exists
 * yet for this module, so there is nothing of its own to add on top of
 * `messages.data.ts`'s CRUD.
 */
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
