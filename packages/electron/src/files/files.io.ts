import { dialog } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ATTACHMENT_ARTIFACT_MAX_BYTES, mimeFromFilename } from '@lrd-chat/shared/constants';
import type { FileData } from '../types.js';

/**
 * Private: plain filesystem I/O (Save As dialogs, reading a tool-produced
 * artifact back) — a genuinely separate concern from `files.ts`'s MCP-aware
 * attachment-preparation decision tree. Only `files.ts` imports this.
 */

/**
 * Copies a file a tool produced to wherever the user picks. The artifact is
 * left where the tool wrote it — the app never moves or deletes it.
 */
export const saveArtifact = async (filePath: string, suggestedName: string): Promise<boolean> => {
  const result = await dialog.showSaveDialog({ defaultPath: suggestedName });
  if (result.canceled || !result.filePath) return false;
  await fs.promises.copyFile(filePath, result.filePath);
  return true;
};

/**
 * Writes arbitrary text content to a user-chosen path (Save As). Unlike
 * `saveArtifact`, there is no existing source file — the caller already has
 * the content in memory (e.g. exported MCP server config JSON).
 */
export const saveTextFile = async (contents: string, suggestedName: string): Promise<boolean> => {
  const result = await dialog.showSaveDialog({ defaultPath: suggestedName });
  if (result.canceled || !result.filePath) return false;
  await fs.promises.writeFile(result.filePath, contents, 'utf-8');
  return true;
};

/**
 * Opens a user-chosen text file (Open dialog, JSON filter) and returns its
 * path + content — the import counterpart of `saveTextFile` (e.g. importing
 * an exported MCP server config JSON). Returns `null` when the user cancels
 * or the file can't be read.
 */
export const openTextFile = async (): Promise<{ path: string; contents: string } | null> => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  try {
    return { path: filePath, contents: await fs.promises.readFile(filePath, 'utf-8') };
  } catch {
    return null;
  }
};

/** Reads a produced file back so it can be attached to the conversation. */
export const readArtifact = async (filePath: string): Promise<FileData | null> => {
  try {
    const stats = await fs.promises.stat(filePath);
    if (!stats.isFile() || stats.size > ATTACHMENT_ARTIFACT_MAX_BYTES) return null;
    const data = await fs.promises.readFile(filePath);
    const name = path.basename(filePath);
    return { name, mimeType: mimeFromFilename(name), data: new Uint8Array(data) };
  } catch {
    return null;
  }
};
