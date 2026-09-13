import { ipcMain } from 'electron';
import * as db from '../db/db.js';
import type { Message } from '../types.js';

export function registerMessageHandlers(): void {
  ipcMain.handle('messages:get', (_event, sessionId: string): Message[] => {
    try {
      return db.getMessages(sessionId);
    } catch (error) {
      throw new Error(`Failed to get messages: ${error}`);
    }
  });

  ipcMain.handle('messages:add', (_event, message: Omit<Message, 'createdAt'>): Message => {
    try {
      return db.addMessage(message);
    } catch (error) {
      throw new Error(`Failed to add message: ${error}`);
    }
  });
}
