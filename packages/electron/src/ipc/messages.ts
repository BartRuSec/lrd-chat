import { ipcMain } from 'electron';
import * as db from '../db/db.js';
import type { Message, AddMessageResult } from '../types.js';

export function registerMessageHandlers(): void {
  ipcMain.handle('messages:get', (_event, sessionId: string): Message[] => {
    try {
      return db.getMessages(sessionId);
    } catch (error) {
      throw new Error(`Failed to get messages: ${error}`);
    }
  });

  /**
   * The auto-assign check is invoked HERE, not inside `db.addMessage` — that
   * function is a pure persistence primitive with dozens of direct call
   * sites in tests; folding filter policy into it would make every caller
   * implicitly pay for a categories lookup. This IPC handler is the "a user
   * added a message" boundary, so it is the natural policy point. System
   * markers never enter `messages_fts` and never trigger auto-assignment —
   * same role gate as the FTS-insertion guard inside `db.addMessage`.
   */
  ipcMain.handle('messages:add', (_event, message: Omit<Message, 'createdAt'>): AddMessageResult => {
    try {
      const persisted = db.addMessage(message);
      const autoAssignedCategoryId = message.role !== 'system' ? db.autoAssignCategoryForSession(message.sessionId) : null;
      return { ...persisted, autoAssignedCategoryId };
    } catch (error) {
      throw new Error(`Failed to add message: ${error}`);
    }
  });
}
