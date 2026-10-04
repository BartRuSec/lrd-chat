import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Per-app-run directory for attachment bytes that have no file on disk any
 * more. A fresh UUID each run keeps paths unguessable and stops two runs
 * colliding on the same attachment id.
 */
const runNonce = randomUUID();

/**
 * `app.getPath('temp')` is unavailable in unit tests (no Electron app), so the
 * root is resolved lazily and falls back to the OS temp dir.
 */
const tempRoot = (): string => {
  let base = os.tmpdir();
  try {
    // Resolved lazily through createRequire: importing `electron` at module
    // load breaks the node-side unit tests, which never boot an app.
    const { app } = createRequire(import.meta.url)('electron') as typeof import('electron');
    const fromApp = app?.getPath('temp');
    if (fromApp) base = fromApp;
  } catch {
    // No Electron app (unit tests) — the OS temp dir is the right answer.
  }
  return path.join(base, 'lrd-chat', runNonce);
};

/**
 * A filename safe to write: basename only (no traversal), a conservative
 * whitelist, no leading dots, length-clamped. The extension is preserved
 * because content sniffers — and Tika — rely on it.
 */
export const safeFilename = (filename: string): string => {
  const base = path
    .basename(filename)
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .slice(-120);
  return base === '' ? 'attachment.bin' : base;
};

/** True when the path names a readable regular file. */
export const isReadableFile = (filePath: string): boolean => {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
};

/**
 * Writes the stored bytes to a private file so a path-based MCP tool can read
 * an attachment whose original is gone (a prior turn, or a moved file).
 * Idempotent within one app run.
 */
export const materializeAttachment = (id: string, filename: string, data: Uint8Array): string => {
  const dir = path.join(tempRoot(), 'in', id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = path.join(dir, safeFilename(filename));
  if (!isReadableFile(filePath)) {
    fs.writeFileSync(filePath, data, { mode: 0o600 });
  }
  return filePath;
};

/**
 * The path a tool should be given for an attachment.
 *
 * The file the user attached already exists on disk, so the real path is used
 * verbatim — copying would only manufacture a second, staler copy, and a tool
 * asked to run or convert the file has to be pointed at the actual one.
 * `sourcePath` is renderer-supplied and therefore untrusted: anything that is
 * not a readable regular file falls back to the stored bytes.
 */
export const resolveAttachmentPath = (
  attachment: { id: string; filename: string; data: Uint8Array },
  sourcePath?: string,
): string =>
  sourcePath && isReadableFile(sourcePath)
    ? sourcePath
    : materializeAttachment(attachment.id, attachment.filename, attachment.data);

/** A run directory untouched for this long is assumed to be a crash leftover. */
const STALE_RUN_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Removes THIS run's directory only. Only files the app itself wrote are
 * touched — never a user's own file, and never anything a tool produced
 * elsewhere. Scoped to the run nonce so a second instance running at the same
 * time does not have its attachment copies pulled out from under it.
 */
export const sweepWorkspace = (): void => {
  try {
    fs.rmSync(tempRoot(), { recursive: true, force: true });
  } catch {
    // Best effort — a locked or already-removed directory is not an error.
  }
};

/**
 * Removes run directories left behind by a previous crash. Age-gated rather
 * than "everything that isn't me", so a concurrently running instance keeps
 * its files. Startup only.
 */
export const sweepStaleWorkspaces = (): void => {
  const root = path.dirname(tempRoot());
  const cutoff = Date.now() - STALE_RUN_AGE_MS;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return; // Nothing has been written yet.
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    if (dir === tempRoot()) continue;
    try {
      if (fs.statSync(dir).mtimeMs < cutoff) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch {
      // Another instance may have removed it first.
    }
  }
};
