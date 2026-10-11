import type { Category } from '../types.js';
import { getDb } from '../db/db.js';
import { withTransaction } from '../db/transaction.js';
import {
  getCategory,
  getCategoriesNeedingEmbedding,
  categoryHasEmbedding,
  getActiveClassifiableCategoryEmbeddings,
  setCategoryEmbedding,
  foldSessionIntoCategoryCentroid,
  foldSessionsIntoCategoryCentroid,
  unfoldSessionFromCategoryCentroid,
} from '../categories/categories.data.js';
import { getRecentSessionIdsInCategory, getUnassignedSessionIds, getSessionCategoryId, setSessionCategoryRow } from '../sessions/sessions.data.js';
import { getFirstExchangeTextBatch } from '../messages/messages.data.js';
import type { ResolvedEmbeddings } from '../embeddings/embeddings.js';
import {
  categoryEmbeddingText,
  sessionEmbeddingText,
  withE5Prefix,
  normalizeVector,
  sumVectors,
  type ClassifiableCategory,
} from './classification.classifier.js';
import { CATEGORY_CENTROID_MAX_MEMBERS } from '@lrd-chat/shared/constants';
import { createLogger } from '../logging/logging.js';

const log = createLogger('classification');

/**
 * Private, pre-existing distinct concern: fold/unfold/rebuild orchestration and the classify
 * commit step. Everything here that touches `categories`/`sessions`/`messages` data goes through
 * each module's single `.data.ts` entry point (see `classification/AGENTS.md` for the exact
 * read/write exception list) — plain reads (`getCategoriesNeedingEmbedding`, `categoryHasEmbedding`,
 * `getActiveClassifiableCategoryEmbeddings`) are the READ exception; writing a category's
 * embedding columns (`setCategoryEmbedding`, `foldSessionIntoCategoryCentroid`,
 * `foldSessionsIntoCategoryCentroid`, `unfoldSessionFromCategoryCentroid`) and
 * `commitAutoClassification`'s `setSessionCategoryRow` call are two SEPARATE, narrower WRITE
 * exceptions — don't conflate either with the read exception.
 */

export { getCategoriesNeedingEmbedding, categoryHasEmbedding, foldSessionIntoCategoryCentroid, foldSessionsIntoCategoryCentroid, unfoldSessionFromCategoryCentroid };

/** A category's up-to-`CATEGORY_CENTROID_MAX_MEMBERS` most-recently-active member sessions' first exchange text. */
export const getCategoryMemberSessionTexts = (
  categoryId: string,
  limit: number = CATEGORY_CENTROID_MAX_MEMBERS,
): Array<{ userMsg: string; aiMsg: string }> => {
  const sessionIds = getRecentSessionIdsInCategory(categoryId, limit);
  const textsById = getFirstExchangeTextBatch(sessionIds);
  return sessionIds.map((id) => textsById.get(id)).filter((t): t is { userMsg: string; aiMsg: string } => t !== undefined);
};

/** Rebuilds a category's centroid from scratch: seed embedding plus up to `CATEGORY_CENTROID_MAX_MEMBERS` member embeddings, summed. */
export const rebuildCategoryCentroid = (categoryId: string, seedEmbedding: Float32Array, memberEmbeddings: Float32Array[], model: string): void => {
  const sum = sumVectors([seedEmbedding, ...memberEmbeddings]);
  setCategoryEmbedding(categoryId, sum, model, memberEmbeddings.length + 1);
};

/**
 * Active, currently-comparable categories, ready for `pickBestCategory`. Filters on the EXACT
 * embedding source (not just "has an embedding") so a category whose vector came from a
 * different model/provider never gets compared against a session embedded with the new one —
 * it simply sits out classification until its centroid is rebuilt (see `ensureCategoryEmbeddings`).
 */
export const getActiveClassifiableCategories = (model: string): ClassifiableCategory[] =>
  getActiveClassifiableCategoryEmbeddings(model)
    .filter((c): c is { id: string; embedding: Float32Array } => c.embedding !== null)
    .map((c) => ({ id: c.id, embedding: normalizeVector(c.embedding) }));

/**
 * Fully-synchronous commit step — no `await` anywhere, so nothing can interleave between the
 * guard SELECT and the assignment UPDATE (better-sqlite3 is synchronous, the main process is
 * single-threaded). Returns the assigned category id, or `null` if the session was already
 * categorized by the time this runs (a manual move, or a concurrent call, won the race).
 */
export const commitAutoClassification = (sessionId: string, categoryId: string): string | null => {
  // `getSessionCategoryId` returns `null` for both an absent session and an uncategorized one;
  // only a non-null value (already categorized) is the guard this function has always applied.
  if (getSessionCategoryId(sessionId) !== null) return null;
  // classification exception: writes sessions.data.ts directly, skips sessions.ts's
  // moveSessionToCategory fold orchestration (bulk classification folds separately) —
  // see sessions/AGENTS.md and the backend reorg plan's "write exception".
  setSessionCategoryRow(sessionId, categoryId, 'start');
  return categoryId;
};

/** Bulk variant of `commitAutoClassification` — one transaction. Returns the `sessionId`s actually assigned. */
export const commitAutoClassifications = (assignments: Array<{ sessionId: string; categoryId: string }>): string[] =>
  withTransaction(getDb(), () => {
    const assignedIds: string[] = [];
    for (const a of assignments) {
      if (commitAutoClassification(a.sessionId, a.categoryId)) assignedIds.push(a.sessionId);
    }
    return assignedIds;
  });

/** Currently-unassigned sessions with their first user/assistant message text, for "Autoclassify". */
export const getUnassignedSessionsForClassification = (
  limit?: number,
): Array<{ id: string; userMsg: string; aiMsg: string }> => {
  const sessionIds = getUnassignedSessionIds(limit);
  const textsById = getFirstExchangeTextBatch(sessionIds);
  return sessionIds.map((id) => ({ id, ...(textsById.get(id) ?? { userMsg: '', aiMsg: '' }) }));
};

const embedAndRebuild = async (category: Category, resolved: ResolvedEmbeddings, signal?: AbortSignal): Promise<void> => {
  const members = getCategoryMemberSessionTexts(category.id);
  const texts = withE5Prefix(resolved.key, 'passage', [
    categoryEmbeddingText(category.name, category.description),
    ...members.map((m) => sessionEmbeddingText(m.userMsg, m.aiMsg)),
  ]);
  const vectors = await resolved.embed(texts);
  if (signal?.aborted) return; // superseded by a newer change — discard, the latest schedule wins
  rebuildCategoryCentroid(category.id, vectors[0], vectors.slice(1), resolved.key);
};

const REBUILD_DEBOUNCE_MS = 500;

interface PendingRebuild {
  timer: ReturnType<typeof setTimeout> | null;
  controller: AbortController | null;
}

/** Notified with the current pending-rebuild count every time it changes. No Electron dependency here — `ipc/ipc.registry.ts` wires this to a renderer broadcast. */
export type CentroidRebuildListener = (pendingCount: number) => void;

/**
 * Debounced, cancel-and-restart background centroid rebuild — one pending/in-flight job per
 * category. A new call for the same category cancels whatever was pending or running and starts
 * over, so rapid successive membership changes (or edits) coalesce into a single rebuild against
 * the final state instead of racing to completion with a stale one.
 */
class CentroidRebuildScheduler {
  private pending = new Map<string, PendingRebuild>();
  private listeners = new Set<CentroidRebuildListener>();

  /** Returns an unsubscribe function. */
  onStatusChange(listener: CentroidRebuildListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) listener(this.pending.size);
  }

  scheduleRebuild(categoryId: string, resolved: ResolvedEmbeddings, debounceMs = REBUILD_DEBOUNCE_MS): void {
    this.cancel(categoryId);
    const timer = setTimeout(() => {
      void this.run(categoryId, resolved);
    }, debounceMs);
    this.pending.set(categoryId, { timer, controller: null });
    this.notify();
  }

  private cancel(categoryId: string): void {
    const entry = this.pending.get(categoryId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.controller?.abort();
    this.pending.delete(categoryId);
  }

  private async run(categoryId: string, resolved: ResolvedEmbeddings): Promise<void> {
    const controller = new AbortController();
    this.pending.set(categoryId, { timer: null, controller });
    const category = getCategory(categoryId);
    try {
      if (category) await embedAndRebuild(category, resolved, controller.signal);
    } catch (error) {
      log.error(`Background centroid rebuild failed for category ${categoryId}:`, error);
    } finally {
      if (this.pending.get(categoryId)?.controller === controller) this.pending.delete(categoryId);
      this.notify();
    }
  }
}

export const centroidRebuildScheduler = new CentroidRebuildScheduler();

/**
 * Ensures every active category the resolved embeddings source needs has a usable centroid
 * before `getActiveClassifiableCategories` is consulted. A category with NO embedding yet is
 * rebuilt inline and awaited (bounded cost, one `embed()` call) so it's usable the moment it's
 * needed. A category that already has one, just from a different model/provider, is rebuilt in
 * the BACKGROUND instead — it simply won't appear in `getActiveClassifiableCategories` until
 * that finishes, rather than blocking this call (the case that used to mean N sequential embed
 * calls after every provider/model switch).
 */
export const ensureCategoryEmbeddings = async (resolved: ResolvedEmbeddings): Promise<void> => {
  const stale = getCategoriesNeedingEmbedding(resolved.key);
  for (const category of stale) {
    if (categoryHasEmbedding(category.id)) {
      centroidRebuildScheduler.scheduleRebuild(category.id, resolved, 0);
    } else {
      await embedAndRebuild(category, resolved);
    }
  }
};
