import { ipcMain } from 'electron';
import { mimeFromFilename } from '@lrdchat/constants';
import * as messages from '../messages/messages.js';
import * as files from '../files/files.js';
import type {
  FileData,
  AttachmentMeta,
  PrepareAttachmentsRequest,
  PreparedAttachment,
} from '../types.js';

export function registerFileHandlers(): void {
  ipcMain.handle('files:addAttachment', (_event, messageId: string, fileData: FileData): AttachmentMeta => {
    try {
      const saved = messages.addAttachment({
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

  ipcMain.handle(
    'files:prepare',
    (_event, req: PrepareAttachmentsRequest): Promise<PreparedAttachment[]> =>
      files.prepareAttachments(req.ids, req),
  );

  /** Copies a file a tool produced to wherever the user picks. */
  ipcMain.handle(
    'files:saveArtifact',
    (_event, filePath: string, suggestedName: string): Promise<boolean> =>
      files.saveArtifact(filePath, suggestedName),
  );

  /** Writes arbitrary text content to a user-chosen path (Save As). */
  ipcMain.handle(
    'files:saveTextFile',
    (_event, contents: string, suggestedName: string): Promise<boolean> =>
      files.saveTextFile(contents, suggestedName),
  );

  /** Reads a produced file back so it can be attached to the conversation. */
  ipcMain.handle('files:readArtifact', (_event, filePath: string): Promise<FileData | null> =>
    files.readArtifact(filePath),
  );

  ipcMain.handle('files:getFile', (_event, attachmentId: string): { data: Uint8Array; mime: string } | null => {
    try {
      return messages.getFile(attachmentId);
    } catch (error) {
      throw new Error(`Failed to get file: ${error}`);
    }
  });
}
