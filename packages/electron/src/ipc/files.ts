import { ipcMain, dialog } from 'electron';
import * as db from '../db/db.js';
import type { FileData, AttachmentMeta } from '../types.js';

export function registerFileHandlers(): void {
  ipcMain.handle('files:addAttachment', (_event, messageId: string, fileData: FileData): AttachmentMeta => {
    try {
      const saved = db.addAttachment({
        id: crypto.randomUUID(),
        messageId,
        filename: fileData.name,
        mimeType: fileData.mimeType,
        data: fileData.data,
      });
      return {
        id: saved.id,
        messageId: saved.messageId,
        filename: saved.filename,
        mimeType: saved.mimeType,
        size: saved.size,
      };
    } catch (error) {
      throw new Error(`Failed to add attachment: ${error}`);
    }
  });

  ipcMain.handle('files:getFile', (_event, attachmentId: string): { data: Uint8Array; mime: string } | null => {
    try {
      return db.getFile(attachmentId);
    } catch (error) {
      throw new Error(`Failed to get file: ${error}`);
    }
  });

  ipcMain.handle('files:openFilePicker', async (): Promise<FileData[] | null> => {
    try {
      const result = await dialog.showOpenDialog({
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: 'All Files', extensions: ['*'] },
        ],
      });

      if (result.canceled || !result.filePaths.length) {
        return null;
      }

      const fs = await import('fs');
      const path = await import('path');

      const files: FileData[] = result.filePaths.map((filePath) => {
        const data = fs.readFileSync(filePath);
        const ext = path.extname(filePath).toLowerCase();
        const mimeMap: Record<string, string> = {
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.gif': 'image/gif',
          '.webp': 'image/webp',
          '.svg': 'image/svg+xml',
          '.txt': 'text/plain',
          '.md': 'text/markdown',
          '.json': 'application/json',
          '.pdf': 'application/pdf',
        };
        const mimeType = mimeMap[ext] || 'application/octet-stream';
        return {
          name: path.basename(filePath),
          mimeType,
          data: new Uint8Array(data),
        };
      });

      return files;
    } catch (error) {
      throw new Error(`Failed to open file picker: ${error}`);
    }
  });
}
