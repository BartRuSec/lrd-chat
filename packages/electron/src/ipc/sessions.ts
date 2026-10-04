import { ipcMain } from 'electron';
import * as sessions from '../sessions/sessions.js';
import { searchSessionsByContent } from '../messages/messages.js';
import type { Session, SessionSearchHit, EmbeddingsConfig } from '../types.js';

export function registerSessionHandlers(): void {
  ipcMain.handle('session:create', (_event, name: string, model: string, systemPrompt?: string): Session => {
    try {
      const session = sessions.createSession({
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
        return sessions.forkSession({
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
      sessions.deleteSession(id);
    } catch (error) {
      throw new Error(`Failed to delete session: ${error}`);
    }
  });

  ipcMain.handle('session:rename', (_event, id: string, name: string): void => {
    try {
      sessions.renameSession(id, name);
    } catch (error) {
      throw new Error(`Failed to rename session: ${error}`);
    }
  });

  ipcMain.handle('session:get', (_event, id: string): Session | null => {
    try {
      return sessions.getSession(id);
    } catch (error) {
      throw new Error(`Failed to get session: ${error}`);
    }
  });

  ipcMain.handle('session:getAll', (): Session[] => {
    try {
      return sessions.getAllSessions();
    } catch (error) {
      throw new Error(`Failed to get all sessions: ${error}`);
    }
  });

  ipcMain.handle('session:reorder', (_event, orderedIds: string[]): void => {
    try {
      sessions.reorderSessions(orderedIds);
    } catch (error) {
      throw new Error(`Failed to reorder sessions: ${error}`);
    }
  });

  ipcMain.handle('session:search', (_event, query: string): SessionSearchHit[] => {
    try {
      return searchSessionsByContent(query);
    } catch (error) {
      throw new Error(`Failed to search sessions: ${error}`);
    }
  });

  /**
   * Manual assignment — menu "Move to category" and drag & drop. See
   * `sessions/sessions.category.ts`'s `moveSessionToCategory` for the
   * centroid fold/unfold/rebuild orchestration this wraps.
   */
  ipcMain.handle(
    'session:setCategory',
    (_event, sessionId: string, categoryId: string | null, embeddingsConfig?: EmbeddingsConfig): Session => {
      try {
        return sessions.moveSessionToCategory(sessionId, categoryId, embeddingsConfig);
      } catch (error) {
        throw new Error(`Failed to set session category: ${error}`);
      }
    },
  );
}
