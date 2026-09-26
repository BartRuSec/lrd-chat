import { ipcMain } from 'electron';
import * as db from '../db/db.js';
import type { Session, SessionSearchHit } from '../types.js';

export function registerSessionHandlers(): void {
  ipcMain.handle('session:create', (_event, name: string, model: string, systemPrompt?: string): Session => {
    try {
      const session = db.createSession({
        id: crypto.randomUUID(),
        name,
        model,
        systemPrompt: systemPrompt || '',
      });
      return session;
    } catch (error) {
      throw new Error(`Failed to create session: ${error}`);
    }
  });

  ipcMain.handle(
    'session:fork',
    (_event, sourceSessionId: string, anchorMessageId: string, mode: 'prefix' | 'suffix', newName: string): Session => {
      try {
        return db.forkSession({
          sourceSessionId,
          anchorMessageId,
          mode,
          newSessionId: crypto.randomUUID(),
          newName,
        });
      } catch (error) {
        throw new Error(`Failed to fork session: ${error}`);
      }
    },
  );

  ipcMain.handle('session:delete', (_event, id: string): void => {
    try {
      db.deleteSession(id);
    } catch (error) {
      throw new Error(`Failed to delete session: ${error}`);
    }
  });

  ipcMain.handle('session:rename', (_event, id: string, name: string): void => {
    try {
      db.renameSession(id, name);
    } catch (error) {
      throw new Error(`Failed to rename session: ${error}`);
    }
  });

  ipcMain.handle('session:get', (_event, id: string): Session | null => {
    try {
      return db.getSession(id);
    } catch (error) {
      throw new Error(`Failed to get session: ${error}`);
    }
  });

  ipcMain.handle('session:getAll', (): Session[] => {
    try {
      return db.getAllSessions();
    } catch (error) {
      throw new Error(`Failed to get all sessions: ${error}`);
    }
  });

  ipcMain.handle('session:reorder', (_event, orderedIds: string[]): void => {
    try {
      db.reorderSessions(orderedIds);
    } catch (error) {
      throw new Error(`Failed to reorder sessions: ${error}`);
    }
  });

  ipcMain.handle('session:search', (_event, query: string): SessionSearchHit[] => {
    try {
      return db.searchSessionsByContent(query);
    } catch (error) {
      throw new Error(`Failed to search sessions: ${error}`);
    }
  });

  ipcMain.handle('session:setCategory', (_event, sessionId: string, categoryId: string | null): Session => {
    try {
      return db.setSessionCategory(sessionId, categoryId);
    } catch (error) {
      throw new Error(`Failed to set session category: ${error}`);
    }
  });
}
