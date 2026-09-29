import { ipcMain } from 'electron';
import * as db from '../db/db.js';
import { categoryEmbeddingText, sessionEmbeddingText, pickBestCategory, scoreCategories } from '../db/embeddingClassifier.js';
import { embedTexts } from './embeddings.js';
import type { Category, CategoryContentInput, ClassifyUnassignedResult, ClassifySessionResult, ApiType } from '../types.js';

interface EmbeddingsConfig {
  apiEndpoint: string;
  apiKey?: string;
  apiType: ApiType;
  embeddingsModel?: string;
}

/** `true` only when there's an embeddings-capable connection configured — Anthropic has no embeddings API at all (see `ipc/embeddings.ts`). */
const canEmbed = (config: EmbeddingsConfig): config is EmbeddingsConfig & { embeddingsModel: string } =>
  config.apiType === 'openai' && Boolean(config.embeddingsModel);

/**
 * Ensures every active category has a fresh cached embedding for the given
 * model, computing (and persisting) whichever ones are missing/stale. Shared
 * by `classifySession` and `classifyUnassigned` — both need the SAME
 * up-to-date category vector set before comparing a session against them.
 */
async function ensureCategoryEmbeddings(embeddingConfig: { apiEndpoint: string; apiKey?: string; model: string }): Promise<void> {
  const stale = db.getCategoriesNeedingEmbedding(embeddingConfig.model);
  if (stale.length === 0) return;
  const vectors = await embedTexts(stale.map((c) => categoryEmbeddingText(c.name, c.description)), embeddingConfig);
  db.saveCategoryEmbeddings(stale.map((c, i) => ({ id: c.id, embedding: vectors[i], model: embeddingConfig.model })));
}

export function registerCategoryHandlers(): void {
  ipcMain.handle('categor:list', (): Category[] => {
    try {
      return db.getAllCategories();
    } catch (error) {
      throw new Error(`Failed to list categories: ${error}`);
    }
  });

  ipcMain.handle('categor:create', (_event, name: string): Category => {
    try {
      return db.createCategory(name);
    } catch (error) {
      throw new Error(`Failed to create category: ${error}`);
    }
  });

  ipcMain.handle('categor:rename', (_event, id: string, name: string): void => {
    try {
      const renamed = db.renameCategory(id, name);
      if (!renamed) throw new Error(`Category not found: ${id}`);
    } catch (error) {
      throw new Error(`Failed to rename category: ${error}`);
    }
  });

  ipcMain.handle('categor:delete', (_event, id: string, mode: 'with-sessions' | 'only'): void => {
    try {
      db.deleteCategory(id, mode);
    } catch (error) {
      throw new Error(`Failed to delete category: ${error}`);
    }
  });

  ipcMain.handle('categor:reorder', (_event, orderedIds: string[]): void => {
    try {
      db.reorderCategories(orderedIds);
    } catch (error) {
      throw new Error(`Failed to reorder categories: ${error}`);
    }
  });

  ipcMain.handle('categor:setCollapsed', (_event, id: string, collapsed: boolean): void => {
    try {
      db.setCategoryCollapsed(id, collapsed);
    } catch (error) {
      throw new Error(`Failed to update category: ${error}`);
    }
  });

  ipcMain.handle('categor:setContent', (_event, id: string, content: CategoryContentInput): Category => {
    try {
      const updated = db.setCategoryContent(id, content);
      if (!updated) throw new Error(`Category not found: ${id}`);
      return updated;
    } catch (error) {
      throw new Error(`Failed to update category: ${error}`);
    }
  });

  /**
   * Classifies ONE session by embedding similarity against all active
   * categories. Never throws — a bad/unreachable embeddings endpoint must
   * never surface as a chat-breaking error, since this runs well after the
   * triggering message/turn was already persisted (see `finalizeTurn.ts`).
   */
  ipcMain.handle(
    'categor:classifySession',
    async (
      _event,
      params: { sessionId: string; userMsg: string; aiMsg: string } & EmbeddingsConfig,
    ): Promise<ClassifySessionResult> => {
      try {
        if (!canEmbed(params)) return { outcome: 'skipped', categoryId: null };

        const session = db.getSession(params.sessionId);
        if (!session || session.categoryId !== null) return { outcome: 'skipped', categoryId: null };

        const embeddingConfig = { apiEndpoint: params.apiEndpoint, apiKey: params.apiKey, model: params.embeddingsModel };
        await ensureCategoryEmbeddings(embeddingConfig);

        const classifiable = db.getActiveClassifiableCategories();
        if (classifiable.length === 0) return { outcome: 'skipped', categoryId: null };

        const [sessionVector] = await embedTexts([sessionEmbeddingText(params.userMsg, params.aiMsg)], embeddingConfig);
        const ranked = scoreCategories(sessionVector, classifiable);
        // Calibration signal for EMBEDDING_MATCH_FLOOR/_MARGIN (see constants.ts) —
        // pickBestCategory below discards the scores on a reject, so log the full
        // ranking here where it's still available.
        console.debug('[classify:session]', params.sessionId, ranked);
        const match = pickBestCategory(sessionVector, classifiable);
        if (!match) return { outcome: 'no-match', categoryId: null };

        const assignedId = db.commitAutoClassification(params.sessionId, match.categoryId);
        return {
          outcome: assignedId ? 'classified' : 'skipped',
          categoryId: assignedId,
          score: match.score,
          runnerUp: match.runnerUp,
        };
      } catch (error) {
        console.error('categor:classifySession failed:', error);
        return { outcome: 'skipped', categoryId: null };
      }
    },
  );

  /**
   * Bulk "Execute filter": classifies currently-unassigned sessions against
   * ALL active categories, but only assigns a session to `categoryId` when
   * it is that session's best match — never just "does it clear this one
   * category's own bar" (which would let two categories both claim the same
   * session depending on which menu the user happened to click).
   */
  ipcMain.handle(
    'categor:classifyUnassigned',
    async (
      _event,
      categoryId: string,
      limit: number | undefined,
      embeddingsConfig: EmbeddingsConfig | undefined,
    ): Promise<ClassifyUnassignedResult> => {
      try {
        const category = db.getCategory(categoryId);
        if (!category) throw new Error(`unknown category id '${categoryId}'`);
        if (!embeddingsConfig || !canEmbed(embeddingsConfig)) return { checked: 0, assigned: 0 };

        const embeddingConfig = {
          apiEndpoint: embeddingsConfig.apiEndpoint,
          apiKey: embeddingsConfig.apiKey,
          model: embeddingsConfig.embeddingsModel,
        };
        await ensureCategoryEmbeddings(embeddingConfig);

        const classifiable = db.getActiveClassifiableCategories();
        if (classifiable.length === 0) return { checked: 0, assigned: 0 };

        const sessions = db.getUnassignedSessionsForClassification(limit);
        if (sessions.length === 0) return { checked: 0, assigned: 0 };

        // A session with no messages yet has nothing to embed and can never match.
        const embeddable = sessions.filter((s) => s.userMsg !== '' || s.aiMsg !== '');
        if (embeddable.length === 0) return { checked: sessions.length, assigned: 0 };

        const vectors = await embedTexts(
          embeddable.map((s) => sessionEmbeddingText(s.userMsg, s.aiMsg)),
          embeddingConfig,
        );

        const scored = embeddable.map((s, i) => ({
          sessionId: s.id,
          ranked: scoreCategories(vectors[i], classifiable),
          match: pickBestCategory(vectors[i], classifiable),
        }));
        // Same calibration signal as classifySession, one line per session in the batch.
        console.debug(
          '[classify:bulk]',
          categoryId,
          scored.map(({ sessionId, ranked }) => ({ sessionId, ranked })),
        );

        const assignments = scored
          .filter((r) => r.match?.categoryId === categoryId)
          .map((r) => ({ sessionId: r.sessionId, categoryId }));

        const assigned = db.commitAutoClassifications(assignments);
        return { checked: sessions.length, assigned };
      } catch (error) {
        throw new Error(`Failed to classify unassigned sessions: ${error}`);
      }
    },
  );
}
