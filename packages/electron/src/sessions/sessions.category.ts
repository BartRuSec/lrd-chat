import type { Session } from '../types.js';
import { setSessionCategoryRow, getSession, getSessionCountInCategory } from './sessions.data.js';
import { getEmbeddingsConfig } from '../settings/settings.js';
import { getFirstExchangeText } from '../messages/messages.js';
import { resolveEmbeddings } from '../embeddings/embeddings.js';
import {
  sessionEmbeddingText,
  withE5Prefix,
  foldSessionIntoCategoryCentroid,
  unfoldSessionFromCategoryCentroid,
  centroidRebuildScheduler,
} from '../classification/classification.js';
import { CATEGORY_CENTROID_MAX_MEMBERS } from '@lrd-chat/shared/constants';
import { createLogger } from '../logging/logging.js';

const log = createLogger('sessions');

/**
 * Private: manual category assignment — menu "Move to category" and drag &
 * drop. Only `sessions.ts` imports this; a much heavier, different
 * dependency profile than the rest of `sessions/` (pulls in `embeddings/`
 * and `classification/`), which is why it's split out rather than living
 * directly in the entry.
 *
 * The move itself stays fully synchronous (unchanged UX). If an embeddings
 * backend is usable, this ALSO updates the affected categories' centroids —
 * fire-and-forget, after the response is already sent, so a slow/unreachable
 * embeddings backend never makes a move feel slow. A category still within
 * `CATEGORY_CENTROID_MAX_MEMBERS` gets an exact incremental fold/unfold; a
 * larger one (whose centroid is a bounded sample, not every member) gets a
 * debounced background rebuild instead — cheap membership churn (rapid
 * drags) coalesces into one rebuild of the final state rather than
 * folding/unfolding sessions that may not even be part of the sample.
 */
export const moveSessionToCategory = (
  sessionId: string,
  categoryId: string | null,
): Session => {
  const before = getSession(sessionId);
  const fromCategoryId = before?.categoryId ?? null;
  const updated = setSessionCategoryRow(sessionId, categoryId, 'start');

  // Embeddings config is main-process-owned — read it here (it was always
  // passed in full by the renderer, so nothing changes semantically).
  if (fromCategoryId !== categoryId) {
    const resolved = resolveEmbeddings(getEmbeddingsConfig());
    if (resolved) {
      const fromNeedsRebuild = fromCategoryId !== null && getSessionCountInCategory(fromCategoryId) > CATEGORY_CENTROID_MAX_MEMBERS;
      const toNeedsRebuild = categoryId !== null && getSessionCountInCategory(categoryId) > CATEGORY_CENTROID_MAX_MEMBERS;
      if (fromCategoryId && fromNeedsRebuild) centroidRebuildScheduler.scheduleRebuild(fromCategoryId, resolved);
      if (categoryId && toNeedsRebuild) centroidRebuildScheduler.scheduleRebuild(categoryId, resolved);

      const needsFold = (fromCategoryId && !fromNeedsRebuild) || (categoryId && !toNeedsRebuild);
      if (needsFold) {
        const text = getFirstExchangeText(sessionId);
        if (text) {
          resolved
            .embed(withE5Prefix(resolved.key, 'query', [sessionEmbeddingText(text.userMsg, text.aiMsg)]))
            .then(([vector]) => {
              if (fromCategoryId && !fromNeedsRebuild) unfoldSessionFromCategoryCentroid(fromCategoryId, vector);
              if (categoryId && !toNeedsRebuild) foldSessionIntoCategoryCentroid(categoryId, vector);
            })
            .catch((e: unknown) => log.error('Failed to update category centroids after move:', e));
        }
      }
    }
  }

  return updated;
};
