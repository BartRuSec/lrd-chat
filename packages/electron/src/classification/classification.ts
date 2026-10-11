import { defineEvents } from '@lrd-chat/shared/ipc';
import { getSession } from '../sessions/sessions.data.js';
import { resolveEmbeddings, EmbeddingsTimeoutError } from '../embeddings/embeddings.js';
import {
  ensureCategoryEmbeddings,
  getActiveClassifiableCategories,
  getUnassignedSessionsForClassification,
  commitAutoClassification,
  commitAutoClassifications,
  foldSessionIntoCategoryCentroid,
  foldSessionsIntoCategoryCentroid,
} from './classification.centroid.js';
import { sessionEmbeddingText, pickBestCategory, withE5Prefix } from './classification.classifier.js';
import { checkCalibrationEligibility, runCalibration } from './classification.calibration.js';
import { EMBEDDING_MATCH_FLOOR, EMBEDDING_MATCH_MARGIN } from '@lrd-chat/shared/constants';
import type {
  ClassifySessionResult,
  ClassifyAllResult,
  CalibrationOutcome,
} from '../types.js';
import { getEmbeddingsConfig } from '../settings/settings.js';
import { createLogger } from '../logging/logging.js';
import { notifier } from '../notify/notify.js';

const log = createLogger('classification');

/**
 * Entry point — the only file outside `classification/` anything may import
 * for classification logic. `classifySession`/`classifyAllSessions`/
 * `refreshCentroids`/`calibrateMatching` (this module's primary callable
 * operations, moved here from `ipc/`) are implemented directly
 * here; everything else is re-exported from its private siblings below.
 * `CLASSIFICATION_CATEGORY_EVENTS` is this module's `categor:*` IPC
 * channel/handler list, registered by `ipc/ipc.registry.ts` alongside
 * `categories/categories.ts`'s own `CATEGORY_EVENTS`.
 */

/**
 * Classifies ONE session by embedding similarity against all active categories. Never
 * throws — this runs well after the triggering turn was already persisted (`finalizeTurn.ts`).
 */
export const classifySession = async (
  params: { sessionId: string; userMsg: string; aiMsg: string },
): Promise<ClassifySessionResult> => {
  try {
    // Embeddings config is main-process-owned — read it here, not per-call.
    const cfg = getEmbeddingsConfig();
    if (cfg.autoClassifyEnabled === false) return { outcome: 'skipped', categoryId: null };

    const resolved = resolveEmbeddings(cfg);
    if (!resolved) return { outcome: 'skipped', categoryId: null };

    const session = getSession(params.sessionId);
    if (!session || session.categoryId !== null) return { outcome: 'skipped', categoryId: null };

    await ensureCategoryEmbeddings(resolved);

    const classifiable = getActiveClassifiableCategories(resolved.key);
    if (classifiable.length === 0) return { outcome: 'skipped', categoryId: null };

    const [sessionVector] = await resolved.embed(
      withE5Prefix(resolved.key, 'query', [sessionEmbeddingText(params.userMsg, params.aiMsg)]),
    );
    const match = pickBestCategory(sessionVector, classifiable, cfg.matchThreshold, cfg.matchMargin);
    if (!match) return { outcome: 'no-match', categoryId: null };

    const assignedId = commitAutoClassification(params.sessionId, match.categoryId);
    // Strengthens the centroid with real content — only when the commit
    // actually landed (a manual move may have won the race instead).
    if (assignedId) {
      foldSessionIntoCategoryCentroid(assignedId, sessionVector);
      // The session's categoryId changed — the sessions list (grouping) and
      // the categories (session counts) both need to learn it went stale.
      notifier.notifyChanged('sessions');
      notifier.notifyChanged('categories');
    }
    return {
      outcome: assignedId ? 'classified' : 'skipped',
      categoryId: assignedId,
      score: match.score,
      runnerUp: match.runnerUp,
    };
  } catch (error) {
    log.error('categor:classifySession failed:', error);
    return { outcome: 'skipped', categoryId: null };
  }
};

/**
 * "Autoclassify": classifies every currently-unassigned session against every active category
 * at once, assigning each to its single best-matching category (never just "does it clear this
 * one category's own bar").
 */
export const classifyAllSessions = async (
  limit: number | undefined,
): Promise<ClassifyAllResult> => {
  // Hoisted so the embeddings-timeout catch below can still report how many
  // sessions were checked even though the fetch itself happens inside the try.
  let checked = 0;
  try {
    // Embeddings config is main-process-owned — read it here, not per-call.
    const cfg = getEmbeddingsConfig();
    if (cfg.autoClassifyEnabled === false) return { checked: 0, assigned: 0 };

    const resolved = resolveEmbeddings(cfg);
    if (!resolved) return { checked: 0, assigned: 0 };

    await ensureCategoryEmbeddings(resolved);

    const classifiable = getActiveClassifiableCategories(resolved.key);
    if (classifiable.length === 0) return { checked: 0, assigned: 0 };

    const sessions = getUnassignedSessionsForClassification(limit);
    if (sessions.length === 0) return { checked: 0, assigned: 0 };
    checked = sessions.length;

    // A session with no messages yet has nothing to embed and can never match.
    const embeddable = sessions.filter((s) => s.userMsg !== '' || s.aiMsg !== '');
    if (embeddable.length === 0) return { checked: sessions.length, assigned: 0 };

    const vectors = await resolved.embed(
      withE5Prefix(resolved.key, 'query', embeddable.map((s) => sessionEmbeddingText(s.userMsg, s.aiMsg))),
    );

    const matched: Array<{ sessionId: string; vector: Float32Array; categoryId: string }> = [];
    for (let i = 0; i < embeddable.length; i++) {
      const match = pickBestCategory(vectors[i], classifiable, cfg.matchThreshold, cfg.matchMargin);
      if (match) matched.push({ sessionId: embeddable[i].id, vector: vectors[i], categoryId: match.categoryId });
    }

    const assignedIds = commitAutoClassifications(matched.map((m) => ({ sessionId: m.sessionId, categoryId: m.categoryId })));
    const assignedSet = new Set(assignedIds);

    const vectorsByCategory = new Map<string, Float32Array[]>();
    for (const m of matched) {
      if (!assignedSet.has(m.sessionId)) continue;
      const arr = vectorsByCategory.get(m.categoryId) ?? [];
      arr.push(m.vector);
      vectorsByCategory.set(m.categoryId, arr);
    }
    for (const [categoryId, vecs] of vectorsByCategory) foldSessionsIntoCategoryCentroid(categoryId, vecs);

    if (assignedIds.length > 0) {
      notifier.notifyChanged('sessions');
      notifier.notifyChanged('categories');
    }

    return { checked, assigned: assignedIds.length };
  } catch (error) {
    // A timed-out (hung) embeddings worker is a "backend unusable right now"
    // condition, not a caller bug — honour the never-throw-past-boundary
    // invariant and report the skipped batch instead of throwing. Other
    // unexpected errors (e.g. a db failure mid-batch) still surface.
    if (error instanceof EmbeddingsTimeoutError) {
      log.error('categor:classifyAllSessions failed:', error);
      return { checked, assigned: 0 };
    }
    throw new Error(`Failed to classify sessions: ${error}`);
  }
};

/**
 * Eagerly kicks off background re-indexing right after a model/provider switch, instead of
 * leaving every category silently stale until the next chat message or Autoclassify run
 * happens to call `ensureCategoryEmbeddings` lazily (`classifySession`/`classifyAllSessions`).
 * Fire-and-forget from the renderer's point of view — `ensureCategoryEmbeddings` itself only
 * awaits a NEVER-embedded category inline; an already-embedded-but-stale one is scheduled in
 * the background and reported via `CENTROID_REBUILD_STATUS_CHANNEL`, not awaited here either.
 */
export const refreshCentroids = async (): Promise<void> => {
  try {
    const resolved = resolveEmbeddings(getEmbeddingsConfig());
    if (!resolved) return;
    await ensureCategoryEmbeddings(resolved);
  } catch (error) {
    log.error('categor:refreshCentroids failed:', error);
  }
};

/**
 * "Suggest threshold/margin from my data" — resolves the embeddings backend
 * and applies the floor/margin defaults, then runs the read-only leave-one-
 * out calibration test (see `classification.calibration.ts`). Moved here
 * from `ipc/` — the floor/margin defaulting is a classification
 * policy, not an IPC concern.
 */
export const calibrateMatching = async (): Promise<CalibrationOutcome> => {
  const cfg = getEmbeddingsConfig();
  const resolved = resolveEmbeddings(cfg);
  if (!resolved) return { eligible: false };
  return runCalibration(
    resolved,
    cfg.matchThreshold ?? EMBEDDING_MATCH_FLOOR,
    cfg.matchMargin ?? EMBEDDING_MATCH_MARGIN,
  );
};

export {
  centroidRebuildScheduler,
  foldSessionIntoCategoryCentroid,
  unfoldSessionFromCategoryCentroid,
} from './classification.centroid.js';
export type { CentroidRebuildListener } from './classification.centroid.js';
export { sessionEmbeddingText, withE5Prefix } from './classification.classifier.js';
export { checkCalibrationEligibility, runCalibration };

/**
 * `categor:calibrateMatching`'s channel handler — wraps `calibrateMatching` with the exact
 * `Failed to calibrate matching: ${error}` context the IPC layer used to add. Kept separate from
 * the real function so a direct/internal caller still sees the plain error.
 */
const calibrateMatchingChannel = async (): Promise<CalibrationOutcome> => {
  try {
    return await calibrateMatching();
  } catch (error) {
    throw new Error(`Failed to calibrate matching: ${error}`);
  }
};

export const CLASSIFICATION_CATEGORY_EVENTS = defineEvents([
  { channel: 'categor:classifySession', handler: classifySession },
  { channel: 'categor:classifyAll', handler: classifyAllSessions },
  { channel: 'categor:checkCalibrationEligibility', handler: checkCalibrationEligibility },
  { channel: 'categor:calibrateMatching', handler: calibrateMatchingChannel },
  { channel: 'categor:refreshCentroids', handler: refreshCentroids },
]);
