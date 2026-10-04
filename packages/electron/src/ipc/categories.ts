import { ipcMain, BrowserWindow } from 'electron';
import * as categories from '../categories/categories.js';
import * as classification from '../classification/classification.js';
import { resolveEmbeddings } from '../embeddings/embeddings.js';
import { EMBEDDING_MATCH_FLOOR, EMBEDDING_MATCH_MARGIN, CENTROID_REBUILD_STATUS_CHANNEL } from '@lrdchat/constants';
import type {
  Category,
  CategoryContentInput,
  ClassifyAllResult,
  ClassifySessionResult,
  EmbeddingsConfig,
  CalibrationEligibility,
  CalibrationOutcome,
} from '../types.js';

/**
 * Broadcasts `CentroidRebuildScheduler`'s pending count to every open window whenever it
 * changes — the scheduler itself stays Electron-free (see its `onStatusChange` doc comment); this
 * is the one place that bridges it to a renderer push channel, the same shape as
 * `EMBED_DOWNLOAD_PROGRESS_CHANNEL`. A background rebuild is never triggered BY a live,
 * still-open IPC call (it fires on its own debounce, long after `classifySession`/`classifyAll`
 * already returned), so there's no single `event.sender` to reply to — every window gets it.
 */
function wireCentroidRebuildBroadcast(): void {
  classification.centroidRebuildScheduler.onStatusChange((pendingCount) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(CENTROID_REBUILD_STATUS_CHANNEL, { pendingCount });
    }
  });
}

export function registerCategoryHandlers(): void {
  wireCentroidRebuildBroadcast();

  ipcMain.handle('categor:list', (): Category[] => {
    try {
      return categories.getAllCategories();
    } catch (error) {
      throw new Error(`Failed to list categories: ${error}`);
    }
  });

  ipcMain.handle('categor:create', (_event, name: string): Category => {
    try {
      return categories.createCategory(name);
    } catch (error) {
      throw new Error(`Failed to create category: ${error}`);
    }
  });

  ipcMain.handle('categor:rename', (_event, id: string, name: string): void => {
    try {
      const renamed = categories.renameCategory(id, name);
      if (!renamed) throw new Error(`Category not found: ${id}`);
    } catch (error) {
      throw new Error(`Failed to rename category: ${error}`);
    }
  });

  ipcMain.handle('categor:delete', (_event, id: string, mode: 'with-sessions' | 'only'): void => {
    try {
      categories.deleteCategory(id, mode);
    } catch (error) {
      throw new Error(`Failed to delete category: ${error}`);
    }
  });

  ipcMain.handle('categor:reorder', (_event, orderedIds: string[]): void => {
    try {
      categories.reorderCategories(orderedIds);
    } catch (error) {
      throw new Error(`Failed to reorder categories: ${error}`);
    }
  });

  ipcMain.handle('categor:setCollapsed', (_event, id: string, collapsed: boolean): void => {
    try {
      categories.setCategoryCollapsed(id, collapsed);
    } catch (error) {
      throw new Error(`Failed to update category: ${error}`);
    }
  });

  ipcMain.handle('categor:setContent', (_event, id: string, content: CategoryContentInput): Category => {
    try {
      const updated = categories.setCategoryContent(id, content);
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
    (
      _event,
      params: { sessionId: string; userMsg: string; aiMsg: string } & EmbeddingsConfig,
    ): Promise<ClassifySessionResult> => classification.classifySession(params),
  );

  /**
   * "Autoclassify": classifies every currently-unassigned session against every active category
   * at once, assigning each to its single best-matching category (never just "does it clear this
   * one category's own bar").
   */
  ipcMain.handle(
    'categor:classifyAll',
    (
      _event,
      limit: number | undefined,
      embeddingsConfig: EmbeddingsConfig | undefined,
    ): Promise<ClassifyAllResult> => classification.classifyAllSessions(limit, embeddingsConfig),
  );

  /** Cheap, read-only — whether enough categorized data exists for the calibration test to be meaningful. No embedding model touched. */
  ipcMain.handle('categor:checkCalibrationEligibility', (): CalibrationEligibility => {
    return classification.checkCalibrationEligibility();
  });

  /**
   * "Suggest threshold/margin from my data" — read-only leave-one-out calibration test over
   * already-categorized sessions (see `classification/classification.matchCalibration.ts`). Never
   * mutates a category's centroid or a session's assignment.
   */
  ipcMain.handle(
    'categor:calibrateMatching',
    async (_event, embeddingsConfig: EmbeddingsConfig): Promise<CalibrationOutcome> => {
      try {
        const resolved = resolveEmbeddings(embeddingsConfig);
        if (!resolved) return { eligible: false };
        return await classification.runCalibration(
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
   * Fire-and-forget from the renderer's point of view — `refreshCentroids` itself only awaits a
   * NEVER-embedded category inline; an already-embedded-but-stale one is scheduled in the
   * background and reported via `CENTROID_REBUILD_STATUS_CHANNEL`, not awaited here either.
   */
  ipcMain.handle('categor:refreshCentroids', (_event, embeddingsConfig: EmbeddingsConfig): Promise<void> =>
    classification.refreshCentroids(embeddingsConfig),
  );
}
