import { ipcMain } from 'electron';
import { LOCAL_EMBEDDING_MODELS, EMBED_DOWNLOAD_PROGRESS_CHANNEL } from '@lrdchat/constants';
import type { LocalEmbeddingModelStatus } from '../types.js';
import { isModelDownloaded, requestDownload, deleteModel } from '../embeddings/embeddings.js';

export const registerLocalEmbeddingsHandlers = (): void => {
  ipcMain.handle('embed:listModels', (): LocalEmbeddingModelStatus[] =>
    LOCAL_EMBEDDING_MODELS.map((m) => ({ ...m, downloaded: isModelDownloaded(m.id) })),
  );

  ipcMain.handle('embed:isModelReady', (_event, modelId: string): boolean => isModelDownloaded(modelId));

  /**
   * Explicit, user-triggered download (the user's own correction: no silent
   * auto-download on first classification attempt). Loading the pipeline
   * IS the download — the worker caches the result, so the very next
   * `embedTextsLocal` call for this model reuses it instead of reloading.
   */
  ipcMain.handle('embed:downloadModel', async (event, modelId: string): Promise<void> => {
    const send = (payload: { status: string; file?: string; loaded?: number; total?: number }): void => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(EMBED_DOWNLOAD_PROGRESS_CHANNEL, { modelId, ...payload });
      }
    };
    await requestDownload(modelId, (info) => {
      switch (info.status) {
        case 'progress':
          send({ status: info.status, file: info.file, loaded: info.loaded, total: info.total });
          break;
        case 'initiate':
        case 'download':
        case 'done':
          send({ status: info.status, file: info.file });
          break;
        default:
          send({ status: info.status });
      }
    });
    send({ status: 'ready' });
  });

  ipcMain.handle('embed:deleteModel', (_event, modelId: string): void => {
    deleteModel(modelId);
  });
};
