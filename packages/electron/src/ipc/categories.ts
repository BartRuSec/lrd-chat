import { ipcMain } from 'electron';
import * as db from '../db/db.js';
import { categoryEmbeddingText, sessionEmbeddingText, pickBestCategory, scoreCategories } from '../db/embeddingClassifier.js';
import { embedTexts as embedTextsApi } from './embeddings.js';
import { embedTextsLocal, isModelDownloaded } from './localEmbeddings.js';
import type { Category, CategoryContentInput, ClassifyUnassignedResult, ClassifySessionResult, EmbeddingsConfig } from '../types.js';

export interface ResolvedEmbeddings {
  /** Becomes the stored `embedding_model` — encodes BOTH model id and provider, since switching either invalidates every cached centroid identically (see `getCategoriesNeedingEmbedding`). */
  key: string;
  embed: (texts: string[]) => Promise<Float32Array[]>;
}

/**
 * Resolves which embeddings backend a call should use, or `null` if nothing
 * is usable — the renderer should already be hiding Auto-classify in that
 * case (see `CategoryDialog.tsx`); this is the belt-and-suspenders re-check,
 * mirroring `commitAutoClassification`'s synchronous re-validate pattern.
 * `'local'` needs a downloaded model (`isModelDownloaded`, no chat-connection
 * dependency); `'api'` needs `apiType === 'openai'` (Anthropic has no
 * embeddings endpoint at all) plus a non-empty manually-typed model id.
 */
export function resolveEmbeddings(config: EmbeddingsConfig): ResolvedEmbeddings | null {
  const provider = config.embeddingsProvider ?? 'local';
  if (provider === 'local') {
    const modelId = config.localEmbeddingsModelId;
    if (!modelId || !isModelDownloaded(modelId)) return null;
    return { key: `local:${modelId}`, embed: (texts) => embedTextsLocal(texts, modelId) };
  }
  const model = config.embeddingsModel?.trim();
  if (config.apiType !== 'openai' || !model || !config.apiEndpoint) return null;
  const { apiEndpoint, apiKey } = config;
  return { key: `api:${model}`, embed: (texts) => embedTextsApi(texts, { apiEndpoint, apiKey, model }) };
}

/**
 * Ensures every active category has a fresh, MEMBER-AWARE centroid for the
 * resolved embeddings source — not a bare re-embedded seed. Rebuilds from
 * scratch (seed + every currently-assigned session's first exchange,
 * re-embedded) whenever a category is stale, so the same recompute covers
 * all three invalidation triggers identically: a brand-new category (0
 * members, degenerates to just the seed), an edited name/description, or a
 * switched local model / Local↔API provider. Shared by `classifySession` and
 * `classifyUnassigned` — both need the SAME up-to-date category vectors
 * before comparing a session against them.
 */
async function ensureCategoryEmbeddings(resolved: ResolvedEmbeddings): Promise<void> {
  const stale = db.getCategoriesNeedingEmbedding(resolved.key);
  for (const category of stale) {
    const members = db.getCategoryMemberSessionTexts(category.id);
    const texts = [
      categoryEmbeddingText(category.name, category.description),
      ...members.map((m) => sessionEmbeddingText(m.userMsg, m.aiMsg)),
    ];
    const vectors = await resolved.embed(texts);
    db.rebuildCategoryCentroid(category.id, vectors[0], vectors.slice(1), resolved.key);
  }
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
   * categories. Never throws — a bad/unreachable embeddings backend must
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
        const resolved = resolveEmbeddings(params);
        if (!resolved) return { outcome: 'skipped', categoryId: null };

        const session = db.getSession(params.sessionId);
        if (!session || session.categoryId !== null) return { outcome: 'skipped', categoryId: null };

        await ensureCategoryEmbeddings(resolved);

        const classifiable = db.getActiveClassifiableCategories();
        if (classifiable.length === 0) return { outcome: 'skipped', categoryId: null };

        const [sessionVector] = await resolved.embed([sessionEmbeddingText(params.userMsg, params.aiMsg)]);
        const ranked = scoreCategories(sessionVector, classifiable);
        // Calibration signal for EMBEDDING_MATCH_FLOOR/_MARGIN (see constants.ts) —
        // pickBestCategory below discards the scores on a reject, so log the full
        // ranking here where it's still available.
        console.debug('[classify:session]', params.sessionId, ranked);
        const match = pickBestCategory(sessionVector, classifiable);
        if (!match) return { outcome: 'no-match', categoryId: null };

        const assignedId = db.commitAutoClassification(params.sessionId, match.categoryId);
        // Strengthens the centroid with real content — only when the commit
        // actually landed (a manual move may have won the race instead).
        if (assignedId) db.foldSessionIntoCategoryCentroid(assignedId, sessionVector);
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
        const resolved = embeddingsConfig ? resolveEmbeddings(embeddingsConfig) : null;
        if (!resolved) return { checked: 0, assigned: 0 };

        await ensureCategoryEmbeddings(resolved);

        const classifiable = db.getActiveClassifiableCategories();
        if (classifiable.length === 0) return { checked: 0, assigned: 0 };

        const sessions = db.getUnassignedSessionsForClassification(limit);
        if (sessions.length === 0) return { checked: 0, assigned: 0 };

        // A session with no messages yet has nothing to embed and can never match.
        const embeddable = sessions.filter((s) => s.userMsg !== '' || s.aiMsg !== '');
        if (embeddable.length === 0) return { checked: sessions.length, assigned: 0 };

        const vectors = await resolved.embed(embeddable.map((s) => sessionEmbeddingText(s.userMsg, s.aiMsg)));

        const scored = embeddable.map((s, i) => ({
          sessionId: s.id,
          vector: vectors[i],
          ranked: scoreCategories(vectors[i], classifiable),
          match: pickBestCategory(vectors[i], classifiable),
        }));
        // Same calibration signal as classifySession, one line per session in the batch.
        console.debug(
          '[classify:bulk]',
          categoryId,
          scored.map(({ sessionId, ranked }) => ({ sessionId, ranked })),
        );

        const candidates = scored.filter((r) => r.match?.categoryId === categoryId);
        const assignedIds = db.commitAutoClassifications(candidates.map((r) => ({ sessionId: r.sessionId, categoryId })));
        const assignedSet = new Set(assignedIds);
        for (const c of candidates) {
          if (assignedSet.has(c.sessionId)) db.foldSessionIntoCategoryCentroid(categoryId, c.vector);
        }

        return { checked: sessions.length, assigned: assignedIds.length };
      } catch (error) {
        throw new Error(`Failed to classify unassigned sessions: ${error}`);
      }
    },
  );
}
