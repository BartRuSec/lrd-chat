import { ipcMain } from 'electron';
import * as messages from '../messages/messages.js';
import type { Message } from '../types.js';

export function registerMessageHandlers(): void {
  ipcMain.handle('messages:get', (_event, sessionId: string): Message[] => {
    try {
      return messages.getMessages(sessionId);
    } catch (error) {
      throw new Error(`Failed to get messages: ${error}`);
    }
  });

  /**
   * A pure persistence primitive — no categorization policy here. Embedding
   * classification is triggered from the renderer's `finalizeTurn.ts`
   * (`categor:classifySession`), at the same "turn done" moment as session
   * titling, not from this per-message boundary — it needs the whole first
   * exchange (first user message + first assistant reply), not one message
   * at a time, and the embedding call itself is too slow to run inline here.
   */
  ipcMain.handle('messages:add', (_event, message: Omit<Message, 'createdAt'>): Message => {
    try {
      return messages.addMessage(message);
    } catch (error) {
      throw new Error(`Failed to add message: ${error}`);
    }
  });

  ipcMain.handle('messages:deleteFrom', (_event, sessionId: string, anchorMessageId: string): void => {
    try {
      messages.deleteMessagesFrom(sessionId, anchorMessageId);
    } catch (error) {
      throw new Error(`Failed to delete messages: ${error}`);
    }
  });
}
