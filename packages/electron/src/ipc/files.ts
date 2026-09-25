import { ipcMain, dialog } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ATTACHMENT_ARTIFACT_MAX_BYTES, mimeFromFilename } from '@lrdchat/constants';
import * as db from '../db/db.js';
import type {
  FileData,
  AttachmentMeta,
  PrepareAttachmentsRequest,
  PreparedAttachment,
} from '../types.js';
import { mcpManager } from '../mcp/manager.js';
import { detectTools, selectHandler } from '../mcp/capabilities.js';
import { resolveAttachmentPath } from '../mcp/workspace.js';
import { isTextLikeMime } from '../mcp/mimeKind.js';

/**
 * Works out, for one attachment, what the model should be given: cached text,
 * text a detected MCP tool extracts now, or simply where the file is.
 *
 * Never throws — a failure becomes `error` on the result, because an
 * attachment that cannot be read must still be announced to the model rather
 * than disappearing from the request.
 */
const prepareOne = async (
  id: string,
  req: PrepareAttachmentsRequest,
): Promise<PreparedAttachment> => {
  const row = db.getAttachmentForPrepare(id);
  if (!row) return { id, error: 'Attachment not found' };

  // (1) Cached extraction — never re-run a 60 s tool call for a turn that is
  // simply being resent as history.
  if (row.extractedText) {
    return { id, extractedText: row.extractedText, extractedBy: row.extractedBy };
  }

  const sourcePath = req.sourcePaths?.[id];
  const pathOf = (): string | undefined => {
    try {
      return resolveAttachmentPath(row, sourcePath);
    } catch {
      return undefined;
    }
  };

  // (2) A text-like file needs no tool: the bytes already are the text. It
  // still gets a path, so "run this script" can reach the real file.
  if (isTextLikeMime(row.mimeType)) {
    return { id, localPath: req.exposeLocalPaths ? pathOf() : undefined };
  }

  // (3) Pre-processing by an auto-detected handler. Detection is automatic;
  // the only opt-out is per MCP server (`allowAttachments`).
  const tools = detectTools(mcpManager.getStatuses(), mcpManager.getServerSummaries());
  const handler = selectHandler(row.mimeType, row.filename, tools);
  if (handler) {
    try {
      const qualified = mcpManager.resolveQualifiedName(handler.serverId, handler.toolName);
      if (!qualified) throw new Error(`Tool "${handler.toolName}" is no longer available`);
      const filePath = resolveAttachmentPath(row, sourcePath);
      const text = await mcpManager.callTool(qualified, { [handler.pathArg]: filePath });
      if (text.trim() !== '') {
        db.setAttachmentExtraction(id, text, qualified);
        // No localPath: handing the model a path to a file whose text it
        // already has invites it to call the tool again, once per agentic
        // round.
        return {
          id,
          extractedText: text,
          extractedBy: qualified,
          serverName: handler.serverName,
          toolName: handler.toolName,
        };
      }
    } catch (error) {
      return {
        id,
        error: error instanceof Error ? error.message : String(error),
        serverName: handler.serverName,
        toolName: handler.toolName,
        localPath: req.exposeLocalPaths ? pathOf() : undefined,
      };
    }
  }

  // (4) Nothing could read it — say where it is and let the user decide.
  return { id, localPath: req.exposeLocalPaths ? pathOf() : undefined };
};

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

  ipcMain.handle(
    'files:prepare',
    async (_event, req: PrepareAttachmentsRequest): Promise<PreparedAttachment[]> => {
      // allSettled, so one hung or failing attachment cannot block the send.
      const results = await Promise.allSettled(req.ids.map((id) => prepareOne(id, req)));
      return results.map((result, index) =>
        result.status === 'fulfilled'
          ? result.value
          : { id: req.ids[index], error: String(result.reason) },
      );
    },
  );

  /**
   * Copies a file a tool produced to wherever the user picks. The artifact is
   * left where the tool wrote it — the app never moves or deletes it.
   */
  ipcMain.handle(
    'files:saveArtifact',
    async (_event, filePath: string, suggestedName: string): Promise<boolean> => {
      const result = await dialog.showSaveDialog({ defaultPath: suggestedName });
      if (result.canceled || !result.filePath) return false;
      await fs.promises.copyFile(filePath, result.filePath);
      return true;
    },
  );

  /**
   * Writes arbitrary text content to a user-chosen path (Save As). Unlike
   * `files:saveArtifact`, there is no existing source file — the caller
   * already has the content in memory (e.g. exported MCP server config JSON).
   */
  ipcMain.handle(
    'files:saveTextFile',
    async (_event, contents: string, suggestedName: string): Promise<boolean> => {
      const result = await dialog.showSaveDialog({ defaultPath: suggestedName });
      if (result.canceled || !result.filePath) return false;
      await fs.promises.writeFile(result.filePath, contents, 'utf-8');
      return true;
    },
  );

  /** Reads a produced file back so it can be attached to the conversation. */
  ipcMain.handle('files:readArtifact', async (_event, filePath: string): Promise<FileData | null> => {
    try {
      const stats = await fs.promises.stat(filePath);
      if (!stats.isFile() || stats.size > ATTACHMENT_ARTIFACT_MAX_BYTES) return null;
      const data = await fs.promises.readFile(filePath);
      const name = path.basename(filePath);
      return { name, mimeType: mimeFromFilename(name), data: new Uint8Array(data) };
    } catch {
      return null;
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
