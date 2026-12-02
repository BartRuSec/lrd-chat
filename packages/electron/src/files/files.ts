import { defineEvents } from '@lrd-chat/shared/ipc';
import * as messages from '../messages/messages.js';
import { mcpManager, detectTools, selectHandler, resolveAttachmentPath } from '../mcp/mcp.js';
import type { PrepareAttachmentsRequest, PreparedAttachment } from '../types.js';
import { isTextLikeMime } from './files.mime.js';
import { saveArtifact, saveTextFile, openTextFile, readArtifact } from './files.io.js';

/**
 * Entry point — the only file outside `files/` anything may import for
 * files logic. `prepareAttachments` (this module's primary job — the
 * MCP-aware attachment-preparation decision tree) is implemented directly
 * here; plain filesystem I/O is a genuinely separate concern, kept private
 * in `files.io.ts` and re-exported below.
 */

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
  const row = messages.getAttachmentForPrepare(id);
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
        messages.setAttachmentExtraction(id, text, qualified);
        // The path is still given: without it the model invents one
        // (e.g. /home/user/x.pdf) when it later calls a tool on this file,
        // for instance after the extracted text was truncated.
        return {
          id,
          extractedText: text,
          extractedBy: qualified,
          serverName: handler.serverName,
          toolName: handler.toolName,
          localPath: req.exposeLocalPaths ? pathOf() : undefined,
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

/** Prepares every requested attachment in parallel. `allSettled`, so one hung or failing attachment cannot block the others. */
export const prepareAttachments = async (
  ids: string[],
  req: PrepareAttachmentsRequest,
): Promise<PreparedAttachment[]> => {
  const results = await Promise.allSettled(ids.map((id) => prepareOne(id, req)));
  return results.map((result, index) =>
    result.status === 'fulfilled' ? result.value : { id: ids[index], error: String(result.reason) },
  );
};

export { isTextLikeMime } from './files.mime.js';
export { saveArtifact, saveTextFile, openTextFile, readArtifact };

export const FILE_EVENTS = defineEvents([
  { channel: 'files:prepare', handler: (req: PrepareAttachmentsRequest) => prepareAttachments(req.ids, req) },
  { channel: 'files:saveArtifact', handler: saveArtifact },
  { channel: 'files:saveTextFile', handler: saveTextFile },
  { channel: 'files:openTextFile', handler: openTextFile },
  { channel: 'files:readArtifact', handler: readArtifact },
]);
