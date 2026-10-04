import { ipcMain } from 'electron';
import * as db from '../db/db.js';
import { searchSessionsByContent } from '../messages/messages.js';
import type { Session, SessionSearchHit, EmbeddingsConfig } from '../types.js';
import { sessionEmbeddingText, withE5Prefix } from '../classification/embeddingClassifier.js';
import {
  getCategoryMemberCount,
  getSessionFirstExchangeText,
  foldSessionIntoCategoryCentroid,
  unfoldSessionFromCategoryCentroid,
  centroidRebuildScheduler,
} from '../classification/categoryCentroid.js';
import { CATEGORY_CENTROID_MAX_MEMBERS } from '@lrdchat/constants';
import { resolveEmbeddings } from '../embeddings/embeddings.js';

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
      return searchSessionsByContent(query);
    } catch (error) {
      throw new Error(`Failed to search sessions: ${error}`);
    }
  });

  /**
   * Manual assignment — menu "Move to category" and drag & drop. The move itself stays fully
   * synchronous (unchanged UX). If an embeddings backend is usable, this ALSO updates the
   * affected categories' centroids — fire-and-forget, after the response is already sent, so a
   * slow/unreachable embeddings backend never makes a move feel slow. A category still within
   * `CATEGORY_CENTROID_MAX_MEMBERS` gets an exact incremental fold/unfold; a larger one (whose
   * centroid is a bounded sample, not every member) gets a debounced background rebuild instead
   * — cheap membership churn (rapid drags) coalesces into one rebuild of the final state rather
   * than folding/unfolding sessions that may not even be part of the sample.
   */
  ipcMain.handle(
    'session:setCategory',
    (_event, sessionId: string, categoryId: string | null, embeddingsConfig?: EmbeddingsConfig): Session => {
      try {
        const before = db.getSession(sessionId);
        const fromCategoryId = before?.categoryId ?? null;
        const updated = db.setSessionCategory(sessionId, categoryId);

        if (embeddingsConfig && fromCategoryId !== categoryId) {
          const resolved = resolveEmbeddings(embeddingsConfig);
          if (resolved) {
            const fromNeedsRebuild = fromCategoryId !== null && getCategoryMemberCount(fromCategoryId) > CATEGORY_CENTROID_MAX_MEMBERS;
            const toNeedsRebuild = categoryId !== null && getCategoryMemberCount(categoryId) > CATEGORY_CENTROID_MAX_MEMBERS;
            if (fromCategoryId && fromNeedsRebuild) centroidRebuildScheduler.scheduleRebuild(fromCategoryId, resolved);
            if (categoryId && toNeedsRebuild) centroidRebuildScheduler.scheduleRebuild(categoryId, resolved);

            const needsFold = (fromCategoryId && !fromNeedsRebuild) || (categoryId && !toNeedsRebuild);
            if (needsFold) {
              const text = getSessionFirstExchangeText(sessionId);
              if (text) {
                resolved
                  .embed(withE5Prefix(resolved.key, 'query', [sessionEmbeddingText(text.userMsg, text.aiMsg)]))
                  .then(([vector]) => {
                    if (fromCategoryId && !fromNeedsRebuild) unfoldSessionFromCategoryCentroid(fromCategoryId, vector);
                    if (categoryId && !toNeedsRebuild) foldSessionIntoCategoryCentroid(categoryId, vector);
                  })
                  .catch((e: unknown) => console.error('Failed to update category centroids after move:', e));
              }
            }
          }
        }

        return updated;
      } catch (error) {
        throw new Error(`Failed to set session category: ${error}`);
      }
    },
  );
}
