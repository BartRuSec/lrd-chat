import type { Category } from '../types.js';
import { getDb } from '../db/db.js';
import { getCategory, rowToCategory } from '../categories/categories.data.js';
import type { CategoryRow } from '../categories/categories.types.js';
import { setSessionCategoryRow } from '../sessions/sessions.data.js';
import {
  categoryEmbeddingText,
  sessionEmbeddingText,
  withE5Prefix,
  normalizeVector,
  sumVectors,
  type ClassifiableCategory,
} from './embeddingClassifier.js';
import { CATEGORY_CENTROID_MAX_MEMBERS } from '@lrdchat/constants';

/** Shape `ipc/categories.ts`'s `resolveEmbeddings()` returns — declared locally so this module never imports from `ipc/`. */
export interface EmbeddingsSource {
  key: string;
  embed: (texts: string[]) => Promise<Float32Array[]>;
}

function decodeEmbedding(blob: Buffer | null): Float32Array | null {
  if (!blob) return null;
  return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / Float32Array.BYTES_PER_ELEMENT);
}

function encodeEmbedding(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

/** Active categories whose embedding is missing, or was computed with a different embedding source than `model`. */
export function getCategoriesNeedingEmbedding(model: string): Category[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM categories
       WHERE auto_classify_active = 1 AND (embedding IS NULL OR embedding_model IS NULL OR embedding_model != ?)
       ORDER BY sort_order ASC, id ASC`,
    )
    .all(model) as CategoryRow[];
  return rows.map(rowToCategory);
}

/** Whether a category has ever had a centroid computed (vs. brand new / just invalidated). */
export function categoryHasEmbedding(categoryId: string): boolean {
  const db = getDb();
  const row = db.prepare('SELECT embedding FROM categories WHERE id = ?').get(categoryId) as { embedding: Buffer | null } | undefined;
  return row?.embedding != null;
}

export function getCategoryMemberCount(categoryId: string): number {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE category_id = ?').get(categoryId) as { n: number };
  return row.n;
}

/** A category's up-to-`CATEGORY_CENTROID_MAX_MEMBERS` most-recently-active member sessions' first exchange text. */
export function getCategoryMemberSessionTexts(
  categoryId: string,
  limit: number = CATEGORY_CENTROID_MAX_MEMBERS,
): Array<{ userMsg: string; aiMsg: string }> {
  const db = getDb();
  // INNER join, deliberately not LEFT — a session with no messages yet has
  // nothing to embed and shouldn't crowd a real member out of the window.
  const sessionIds = (
    db
      .prepare(
        `
      SELECT s.id AS id
      FROM sessions s
      JOIN (SELECT session_id, MAX(created_at) AS last_activity FROM messages GROUP BY session_id) m
        ON m.session_id = s.id
      WHERE s.category_id = ?
      ORDER BY m.last_activity DESC
      LIMIT ?
    `,
      )
      .all(categoryId, limit) as Array<{ id: string }>
  ).map((r) => r.id);
  const userStmt = db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY created_at ASC LIMIT 1",
  );
  const aiStmt = db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at ASC LIMIT 1",
  );
  return sessionIds
    .map((id) => ({
      userMsg: (userStmt.get(id) as { content: string } | undefined)?.content ?? '',
      aiMsg: (aiStmt.get(id) as { content: string } | undefined)?.content ?? '',
    }))
    .filter((t) => t.userMsg !== '' || t.aiMsg !== '');
}

/** Rebuilds a category's centroid from scratch: seed embedding plus up to `CATEGORY_CENTROID_MAX_MEMBERS` member embeddings, summed. */
export function rebuildCategoryCentroid(categoryId: string, seedEmbedding: Float32Array, memberEmbeddings: Float32Array[], model: string): void {
  const db = getDb();
  const sum = sumVectors([seedEmbedding, ...memberEmbeddings]);
  db.prepare('UPDATE categories SET embedding = ?, embedding_model = ?, embedding_count = ? WHERE id = ?').run(
    encodeEmbedding(sum),
    model,
    memberEmbeddings.length + 1,
    categoryId,
  );
}

/** Folds one more session's embedding into a category's running sum. No-op if the category has no embedding yet. */
export function foldSessionIntoCategoryCentroid(categoryId: string, sessionVector: Float32Array): void {
  const db = getDb();
  const row = db.prepare('SELECT embedding, embedding_count FROM categories WHERE id = ?').get(categoryId) as
    | { embedding: Buffer | null; embedding_count: number }
    | undefined;
  const existing = row ? decodeEmbedding(row.embedding) : null;
  if (!row || !existing) return;
  const summed = new Float32Array(existing.length);
  for (let i = 0; i < existing.length; i++) summed[i] = existing[i] + sessionVector[i];
  db.prepare('UPDATE categories SET embedding = ?, embedding_count = ? WHERE id = ?').run(
    encodeEmbedding(summed),
    row.embedding_count + 1,
    categoryId,
  );
}

/** Batched variant of `foldSessionIntoCategoryCentroid` for several sessions landing in the same category at once — one read/write instead of one per session. */
export function foldSessionsIntoCategoryCentroid(categoryId: string, sessionVectors: Float32Array[]): void {
  if (sessionVectors.length === 0) return;
  const db = getDb();
  const row = db.prepare('SELECT embedding, embedding_count FROM categories WHERE id = ?').get(categoryId) as
    | { embedding: Buffer | null; embedding_count: number }
    | undefined;
  const existing = row ? decodeEmbedding(row.embedding) : null;
  if (!row || !existing) return;
  const summed = sumVectors([existing, ...sessionVectors]);
  db.prepare('UPDATE categories SET embedding = ?, embedding_count = ? WHERE id = ?').run(
    encodeEmbedding(summed),
    row.embedding_count + sessionVectors.length,
    categoryId,
  );
}

/** Exact inverse of `foldSessionIntoCategoryCentroid`. No-op when there's nothing real to remove (`embedding_count <= 1`, only the seed). */
export function unfoldSessionFromCategoryCentroid(categoryId: string, sessionVector: Float32Array): void {
  const db = getDb();
  const row = db.prepare('SELECT embedding, embedding_count FROM categories WHERE id = ?').get(categoryId) as
    | { embedding: Buffer | null; embedding_count: number }
    | undefined;
  const existing = row ? decodeEmbedding(row.embedding) : null;
  if (!row || !existing || row.embedding_count <= 1) return;
  const subtracted = new Float32Array(existing.length);
  for (let i = 0; i < existing.length; i++) subtracted[i] = existing[i] - sessionVector[i];
  db.prepare('UPDATE categories SET embedding = ?, embedding_count = ? WHERE id = ?').run(
    encodeEmbedding(subtracted),
    row.embedding_count - 1,
    categoryId,
  );
}

/**
 * Active, currently-comparable categories, ready for `pickBestCategory`. Filters on the EXACT
 * embedding source (not just "has an embedding") so a category whose vector came from a
 * different model/provider never gets compared against a session embedded with the new one —
 * it simply sits out classification until its centroid is rebuilt (see `ensureCategoryEmbeddings`).
 */
export function getActiveClassifiableCategories(model: string): ClassifiableCategory[] {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT id, embedding FROM categories WHERE auto_classify_active = 1 AND embedding IS NOT NULL AND embedding_model = ? ORDER BY sort_order ASC, id ASC',
    )
    .all(model) as Array<{ id: string; embedding: Buffer }>;
  return rows
    .map((r) => ({ id: r.id, embedding: decodeEmbedding(r.embedding) }))
    .filter((c): c is ClassifiableCategory => c.embedding !== null)
    .map((c) => ({ id: c.id, embedding: normalizeVector(c.embedding) }));
}

/** One session's first user/assistant message text, for `session:setCategory`'s fold/unfold-on-move. */
export function getSessionFirstExchangeText(sessionId: string): { userMsg: string; aiMsg: string } | null {
  const db = getDb();
  const userStmt = db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY created_at ASC LIMIT 1",
  );
  const aiStmt = db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at ASC LIMIT 1",
  );
  const userMsg = (userStmt.get(sessionId) as { content: string } | undefined)?.content ?? '';
  const aiMsg = (aiStmt.get(sessionId) as { content: string } | undefined)?.content ?? '';
  return userMsg === '' && aiMsg === '' ? null : { userMsg, aiMsg };
}

/**
 * Fully-synchronous commit step — no `await` anywhere, so nothing can interleave between the
 * guard SELECT and the assignment UPDATE (better-sqlite3 is synchronous, the main process is
 * single-threaded). Returns the assigned category id, or `null` if the session was already
 * categorized by the time this runs (a manual move, or a concurrent call, won the race).
 */
export function commitAutoClassification(sessionId: string, categoryId: string): string | null {
  const db = getDb();
  const session = db.prepare('SELECT category_id FROM sessions WHERE id = ?').get(sessionId) as
    | { category_id: string | null }
    | undefined;
  if (!session || session.category_id !== null) return null;
  // classification exception: writes sessions.data.ts directly, skips sessions.ts's
  // moveSessionToCategory fold orchestration (bulk classification folds separately) —
  // see sessions/AGENTS.md and the backend reorg plan's "write exception".
  setSessionCategoryRow(sessionId, categoryId, 'start');
  return categoryId;
}

/** Bulk variant of `commitAutoClassification` — one transaction. Returns the `sessionId`s actually assigned. */
export function commitAutoClassifications(assignments: Array<{ sessionId: string; categoryId: string }>): string[] {
  const db = getDb();
  const assignedIds: string[] = [];
  db.exec('BEGIN');
  try {
    for (const a of assignments) {
      if (commitAutoClassification(a.sessionId, a.categoryId)) assignedIds.push(a.sessionId);
    }
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');
  return assignedIds;
}

/** Currently-unassigned sessions with their first user/assistant message text, for "Autoclassify". */
export function getUnassignedSessionsForClassification(
  limit?: number,
): Array<{ id: string; userMsg: string; aiMsg: string }> {
  const db = getDb();
  const limitClause = typeof limit === 'number' ? 'LIMIT @limit' : '';
  const rows = db
    .prepare(
      `
      SELECT s.id AS id
      FROM sessions s
      LEFT JOIN (SELECT session_id, MAX(created_at) AS last_activity FROM messages GROUP BY session_id) m
        ON m.session_id = s.id
      WHERE s.category_id IS NULL
      ORDER BY COALESCE(m.last_activity, s.created_at) ASC
      ${limitClause}
    `,
    )
    .all(typeof limit === 'number' ? { limit } : {}) as Array<{ id: string }>;

  const userStmt = db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY created_at ASC LIMIT 1",
  );
  const aiStmt = db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at ASC LIMIT 1",
  );
  return rows.map(({ id }) => ({
    id,
    userMsg: (userStmt.get(id) as { content: string } | undefined)?.content ?? '',
    aiMsg: (aiStmt.get(id) as { content: string } | undefined)?.content ?? '',
  }));
}

async function embedAndRebuild(category: Category, resolved: EmbeddingsSource, signal?: AbortSignal): Promise<void> {
  const members = getCategoryMemberSessionTexts(category.id);
  const texts = withE5Prefix(resolved.key, 'passage', [
    categoryEmbeddingText(category.name, category.description),
    ...members.map((m) => sessionEmbeddingText(m.userMsg, m.aiMsg)),
  ]);
  const vectors = await resolved.embed(texts);
  if (signal?.aborted) return; // superseded by a newer change — discard, the latest schedule wins
  rebuildCategoryCentroid(category.id, vectors[0], vectors.slice(1), resolved.key);
}

const REBUILD_DEBOUNCE_MS = 500;

interface PendingRebuild {
  timer: ReturnType<typeof setTimeout> | null;
  controller: AbortController | null;
}

/** Notified with the current pending-rebuild count every time it changes. No Electron dependency here — `ipc/categories.ts` wires this to a renderer broadcast. */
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

  scheduleRebuild(categoryId: string, resolved: EmbeddingsSource, debounceMs = REBUILD_DEBOUNCE_MS): void {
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

  private async run(categoryId: string, resolved: EmbeddingsSource): Promise<void> {
    const controller = new AbortController();
    this.pending.set(categoryId, { timer: null, controller });
    const category = getCategory(categoryId);
    try {
      if (category) await embedAndRebuild(category, resolved, controller.signal);
    } catch (error) {
      console.error(`Background centroid rebuild failed for category ${categoryId}:`, error);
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
export async function ensureCategoryEmbeddings(resolved: EmbeddingsSource): Promise<void> {
  const stale = getCategoriesNeedingEmbedding(resolved.key);
  for (const category of stale) {
    if (categoryHasEmbedding(category.id)) {
      centroidRebuildScheduler.scheduleRebuild(category.id, resolved, 0);
    } else {
      await embedAndRebuild(category, resolved);
    }
  }
}
