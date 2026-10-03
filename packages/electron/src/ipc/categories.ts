import { ipcMain, BrowserWindow } from 'electron';
import * as db from '../db/db.js';
import {
  ensureCategoryEmbeddings,
  getActiveClassifiableCategories,
  getUnassignedSessionsForClassification,
  commitAutoClassification,
  commitAutoClassifications,
  foldSessionIntoCategoryCentroid,
  foldSessionsIntoCategoryCentroid,
  centroidRebuildScheduler,
} from '../classification/categoryCentroid.js';
import { sessionEmbeddingText, pickBestCategory, withE5Prefix } from '../classification/embeddingClassifier.js';
import { checkCalibrationEligibility, runCalibration } from '../classification/matchCalibration.js';
import { embedTexts as embedTextsApi } from './embeddings.js';
import { embedTextsLocal, isModelDownloaded } from './localEmbeddings.js';
import { EMBEDDING_MATCH_FLOOR, EMBEDDING_MATCH_MARGIN, LOCAL_EMBEDDING_DTYPE, CENTROID_REBUILD_STATUS_CHANNEL } from '@lrdchat/constants';
import type {
  Category,
  CategoryContentInput,
  ClassifyAllResult,
  ClassifySessionResult,
  EmbeddingsConfig,
  CalibrationEligibility,
  CalibrationOutcome,
} from '../types.js';

export interface ResolvedEmbeddings {
  /** Becomes the stored `embedding_model` — encodes BOTH model id and provider, since switching either invalidates every cached centroid identically. */
  key: string;
  embed: (texts: string[]) => Promise<Float32Array[]>;
}

/**
 * Resolves which embeddings backend a call should use, or `null` if nothing is usable — the
 * renderer should already be hiding Auto-classify in that case (`CategoryDialog.tsx`); this is
 * the belt-and-suspenders re-check. `'local'` needs a downloaded model; `'api'` needs
 * `apiType === 'openai'` (Anthropic has no embeddings endpoint) plus a non-empty model id.
 */
export function resolveEmbeddings(config: EmbeddingsConfig): ResolvedEmbeddings | null {
  const provider = config.embeddingsProvider ?? 'local';
  if (provider === 'local') {
    const modelId = config.localEmbeddingsModelId;
    if (!modelId || !isModelDownloaded(modelId)) return null;
    // Dtype is part of the key — see `LOCAL_EMBEDDING_DTYPE`'s doc comment. Bumping this suffix
    // (e.g. by changing the dtype) invalidates every existing centroid the same way switching
    // model or provider already does, via the same `embedding_model`-mismatch staleness check.
    return { key: `local:${modelId}:${LOCAL_EMBEDDING_DTYPE}`, embed: (texts) => embedTextsLocal(texts, modelId) };
  }
  const model = config.embeddingsModel?.trim();
  if (config.apiType !== 'openai' || !model || !config.apiEndpoint) return null;
  const { apiEndpoint, apiKey } = config;
  return { key: `api:${model}`, embed: (texts) => embedTextsApi(texts, { apiEndpoint, apiKey, model }) };
}

/**
 * Broadcasts `CentroidRebuildScheduler`'s pending count to every open window whenever it
 * changes — the scheduler itself stays Electron-free (see its `onStatusChange` doc comment); this
 * is the one place that bridges it to a renderer push channel, the same shape as
 * `EMBED_DOWNLOAD_PROGRESS_CHANNEL`. A background rebuild is never triggered BY a live,
 * still-open IPC call (it fires on its own debounce, long after `classifySession`/`classifyAll`
 * already returned), so there's no single `event.sender` to reply to — every window gets it.
 */
function wireCentroidRebuildBroadcast(): void {
  centroidRebuildScheduler.onStatusChange((pendingCount) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(CENTROID_REBUILD_STATUS_CHANNEL, { pendingCount });
    }
  });
}

export function registerCategoryHandlers(): void {
  wireCentroidRebuildBroadcast();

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
   * Classifies ONE session by embedding similarity against all active categories. Never
   * throws — this runs well after the triggering turn was already persisted (`finalizeTurn.ts`).
   */
  ipcMain.handle(
    'categor:classifySession',
    async (
      _event,
      params: { sessionId: string; userMsg: string; aiMsg: string } & EmbeddingsConfig,
    ): Promise<ClassifySessionResult> => {
      try {
        if (params.autoClassifyEnabled === false) return { outcome: 'skipped', categoryId: null };

        const resolved = resolveEmbeddings(params);
        if (!resolved) return { outcome: 'skipped', categoryId: null };

        const session = db.getSession(params.sessionId);
        if (!session || session.categoryId !== null) return { outcome: 'skipped', categoryId: null };

        await ensureCategoryEmbeddings(resolved);

        const classifiable = getActiveClassifiableCategories(resolved.key);
        if (classifiable.length === 0) return { outcome: 'skipped', categoryId: null };

        const [sessionVector] = await resolved.embed(
          withE5Prefix(resolved.key, 'query', [sessionEmbeddingText(params.userMsg, params.aiMsg)]),
        );
        const match = pickBestCategory(sessionVector, classifiable, params.matchThreshold, params.matchMargin);
        if (!match) return { outcome: 'no-match', categoryId: null };

        const assignedId = commitAutoClassification(params.sessionId, match.categoryId);
        // Strengthens the centroid with real content — only when the commit
        // actually landed (a manual move may have won the race instead).
        if (assignedId) foldSessionIntoCategoryCentroid(assignedId, sessionVector);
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
   * "Autoclassify": classifies every currently-unassigned session against every active category
   * at once, assigning each to its single best-matching category (never just "does it clear this
   * one category's own bar").
   */
  ipcMain.handle(
    'categor:classifyAll',
    async (
      _event,
      limit: number | undefined,
      embeddingsConfig: EmbeddingsConfig | undefined,
    ): Promise<ClassifyAllResult> => {
      try {
        if (embeddingsConfig?.autoClassifyEnabled === false) return { checked: 0, assigned: 0 };

        const resolved = embeddingsConfig ? resolveEmbeddings(embeddingsConfig) : null;
        if (!resolved) return { checked: 0, assigned: 0 };

        await ensureCategoryEmbeddings(resolved);

        const classifiable = getActiveClassifiableCategories(resolved.key);
        if (classifiable.length === 0) return { checked: 0, assigned: 0 };

        const sessions = getUnassignedSessionsForClassification(limit);
        if (sessions.length === 0) return { checked: 0, assigned: 0 };

        // A session with no messages yet has nothing to embed and can never match.
        const embeddable = sessions.filter((s) => s.userMsg !== '' || s.aiMsg !== '');
        if (embeddable.length === 0) return { checked: sessions.length, assigned: 0 };

        const vectors = await resolved.embed(
          withE5Prefix(resolved.key, 'query', embeddable.map((s) => sessionEmbeddingText(s.userMsg, s.aiMsg))),
        );

        const matched: Array<{ sessionId: string; vector: Float32Array; categoryId: string }> = [];
        for (let i = 0; i < embeddable.length; i++) {
          const match = pickBestCategory(vectors[i], classifiable, embeddingsConfig?.matchThreshold, embeddingsConfig?.matchMargin);
          if (match) matched.push({ sessionId: embeddable[i].id, vector: vectors[i], categoryId: match.categoryId });
        }

        const assignedIds = commitAutoClassifications(matched.map((m) => ({ sessionId: m.sessionId, categoryId: m.categoryId })));
        const assignedSet = new Set(assignedIds);

        const vectorsByCategory = new Map<string, Float32Array[]>();
        for (const m of matched) {
          if (!assignedSet.has(m.sessionId)) continue;
          const arr = vectorsByCategory.get(m.categoryId) ?? [];
          arr.push(m.vector);
          vectorsByCategory.set(m.categoryId, arr);
        }
        for (const [categoryId, vecs] of vectorsByCategory) foldSessionsIntoCategoryCentroid(categoryId, vecs);

        return { checked: sessions.length, assigned: assignedIds.length };
      } catch (error) {
        throw new Error(`Failed to classify sessions: ${error}`);
      }
    },
  );

  /** Cheap, read-only — whether enough categorized data exists for the calibration test to be meaningful. No embedding model touched. */
  ipcMain.handle('categor:checkCalibrationEligibility', (): CalibrationEligibility => {
    return checkCalibrationEligibility();
  });

  /**
   * "Suggest threshold/margin from my data" — read-only leave-one-out calibration test over
   * already-categorized sessions (see `classification/matchCalibration.ts`). Never mutates a
   * category's centroid or a session's assignment.
   */
  ipcMain.handle(
    'categor:calibrateMatching',
    async (_event, embeddingsConfig: EmbeddingsConfig): Promise<CalibrationOutcome> => {
      try {
        const resolved = resolveEmbeddings(embeddingsConfig);
        if (!resolved) return { eligible: false };
        return await runCalibration(
          resolved,
          embeddingsConfig.matchThreshold ?? EMBEDDING_MATCH_FLOOR,
          embeddingsConfig.matchMargin ?? EMBEDDING_MATCH_MARGIN,
        );
      } catch (error) {
        throw new Error(`Failed to calibrate matching: ${error}`);
      }
    },
  );

  /**
   * Eagerly kicks off background re-indexing right after a model/provider switch, instead of
   * leaving every category silently stale until the next chat message or Autoclassify run
   * happens to call `ensureCategoryEmbeddings` lazily (`categor:classifySession`/`classifyAll`).
   * Fire-and-forget from the renderer's point of view — `ensureCategoryEmbeddings` itself only
   * awaits a NEVER-embedded category inline; an already-embedded-but-stale one is scheduled in
   * the background and reported via `CENTROID_REBUILD_STATUS_CHANNEL`, not awaited here either.
   */
  ipcMain.handle('categor:refreshCentroids', async (_event, embeddingsConfig: EmbeddingsConfig): Promise<void> => {
    try {
      const resolved = resolveEmbeddings(embeddingsConfig);
      if (!resolved) return;
      await ensureCategoryEmbeddings(resolved);
    } catch (error) {
      console.error('categor:refreshCentroids failed:', error);
    }
  });
}
