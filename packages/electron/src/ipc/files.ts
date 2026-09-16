import { ipcMain } from 'electron';
import { mimeFromFilename } from '@lrdchat/constants';
import * as db from '../db/db.js';
import type { FileData, AttachmentMeta } from '../types.js';

export function registerFileHandlers(): void {
  ipcMain.handle('files:addAttachment', (_event, messageId: string, fileData: FileData): AttachmentMeta => {
    try {
      const saved = db.addAttachment({
        id: crypto.randomUUID(),
        messageId,
        filename: fileData.name,
        // The renderer's File.type is a convenience for the immediate UI;
        // the extension map is the authority for what gets stored.
        mimeType: mimeFromFilename(fileData.name, fileData.mimeType),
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
}
