import * as fs from 'node:fs';
import * as path from 'node:path';
import { ATTACHMENT_ARTIFACT_MAX_BYTES, mimeFromFilename } from '@lrd-chat/shared/constants';

/** A file a tool produced, noticed from the arguments the model passed it. */
export interface ProducedArtifact {
  filename: string;
  mimeType: string;
  size: number;
  path: string;
}

const OUTPUT_KEY = /output|dest|target|save|out_?file/i;

/** Rejects obvious non-paths so a prose argument is never stat'ed as a file. */
const looksLikePath = (value: string): boolean =>
  value.length > 0 && value.length < 4096 && !value.includes('\n') && /[/\\]/.test(value);

/**
 * Candidate output paths named in a tool call's arguments, sampled BEFORE the
 * call so a file that already existed is not mistaken for a new one.
 */
export const outputCandidates = (args: Record<string, unknown>): string[] =>
  Object.entries(args)
    .filter(([key, value]) => OUTPUT_KEY.test(key) && typeof value === 'string' && looksLikePath(value))
    .map(([, value]) => value as string);

const statOrNull = (filePath: string): fs.Stats | null => {
  try {
    const stats = fs.statSync(filePath);
    return stats.isFile() ? stats : null;
  } catch {
    return null;
  }
};

/** Snapshot of which candidate paths already exist, taken before the call. */
export const snapshotCandidates = (candidates: string[]): Map<string, number> => {
  const before = new Map<string, number>();
  for (const candidate of candidates) {
    const stats = statOrNull(candidate);
    if (stats) before.set(candidate, stats.mtimeMs);
  }
  return before;
};

/**
 * Files that appeared (or were rewritten) at the paths the model named.
 *
 * Deliberately argument-driven rather than directory-driven: the app never
 * tells a tool where to write, so there is no directory to watch. It also
 * cannot claim a file the tool did not produce — only paths the model itself
 * passed are ever examined.
 */
export const detectProducedArtifacts = (
  candidates: string[],
  before: Map<string, number>,
): ProducedArtifact[] => {
  const produced: ProducedArtifact[] = [];
  for (const candidate of candidates) {
    const stats = statOrNull(candidate);
    if (!stats) continue;
    const previous = before.get(candidate);
    if (previous !== undefined && previous === stats.mtimeMs) continue;
    if (stats.size > ATTACHMENT_ARTIFACT_MAX_BYTES) continue;
    const filename = path.basename(candidate);
    produced.push({
      filename,
      mimeType: mimeFromFilename(filename),
      size: stats.size,
      path: candidate,
    });
  }
  return produced;
};
