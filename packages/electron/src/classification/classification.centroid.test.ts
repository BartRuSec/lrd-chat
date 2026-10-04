import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CATEGORY_CENTROID_MAX_MEMBERS } from '@lrdchat/constants';

interface ShimStatement {
  run: (...params: unknown[]) => unknown;
  get: (...params: unknown[]) => unknown;
  all: (...params: unknown[]) => unknown[];
}

interface ShimDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => ShimStatement;
  close: () => void;
}

/**
 * `better-sqlite3` is rebuilt for the Electron ABI, so it can't load under plain Node in unit
 * tests — shimmed with Node's built-in `node:sqlite` (same SQL dialect) so the real schema/CRUD
 * logic runs for real. Mirrors `db.test.ts`'s shim (Vitest hoisting requires this per-file).
 */
const { DatabaseSync } = vi.hoisted(() => {
  const sqliteModule = process.getBuiltinModule('node:sqlite') as unknown as {
    DatabaseSync: new (filename: string) => ShimDatabase;
  };
  return sqliteModule;
});

vi.mock('better-sqlite3', () => {
  class BetterSqlite3Shim {
    private inner: ShimDatabase;

    constructor(filename: string) {
      this.inner = new DatabaseSync(filename);
    }

    pragma(source: string, options?: { simple?: boolean }): unknown {
      if (options?.simple) {
        const row = this.inner.prepare(`PRAGMA ${source}`).get() as Record<string, unknown>;
        return Object.values(row)[0];
      }
      this.inner.exec(`PRAGMA ${source};`);
      return undefined;
    }

    exec(sql: string): void {
      this.inner.exec(sql);
    }

    prepare(sql: string): ShimStatement {
      const stmt = this.inner.prepare(sql);
      return {
        run: (...params: unknown[]) => stmt.run(...params),
        get: (...params: unknown[]) => stmt.get(...params),
        all: (...params: unknown[]) => stmt.all(...params),
      };
    }

    close(): void {
      this.inner.close();
    }
  }
  return { default: BetterSqlite3Shim };
});

vi.mock('electron', () => ({ app: { getPath: vi.fn(() => '/mock/userData') } }));

import * as db from '../db/db.js';
import * as categories from '../categories/categories.js';
import * as messages from '../messages/messages.data.js';
import * as sessions from '../sessions/sessions.js';
import { setSessionCategoryRow } from '../sessions/sessions.data.js';
import * as centroid from './classification.centroid.js';

let tmpDir: string;
let dbFile: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-centroid-test-'));
  dbFile = path.join(tmpDir, 'test.db');
  db.setDbPathForTests(dbFile);
});

afterEach(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('category embeddings — getCategoriesNeedingEmbedding / rebuildCategoryCentroid / getActiveClassifiableCategories', () => {
  it('an active category with no cached embedding needs one; an inactive category never does', () => {
    const active = categories.createCategory('Active');
    categories.setCategoryContent(active.id, { name: active.name, description: '', active: true });
    const inactive = categories.createCategory('Inactive');

    const needing = centroid.getCategoriesNeedingEmbedding('m1').map((c) => c.id);
    expect(needing).toContain(active.id);
    expect(needing).not.toContain(inactive.id);
  });

  it('a cached embedding computed with a DIFFERENT model is reported as stale', () => {
    const a = categories.createCategory('Work');
    categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });
    centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0]), [], 'old-model');

    expect(centroid.getCategoriesNeedingEmbedding('old-model')).toHaveLength(0); // fresh for THIS model
    expect(centroid.getCategoriesNeedingEmbedding('new-model').map((c) => c.id)).toEqual([a.id]); // stale for a different one
  });

  it('rebuildCategoryCentroid round-trips through getActiveClassifiableCategories, ordered sort_order ASC', () => {
    const a = categories.createCategory('A');
    const b = categories.createCategory('B');
    categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });
    categories.setCategoryContent(b.id, { name: b.name, description: '', active: true });
    centroid.rebuildCategoryCentroid(b.id, new Float32Array([0, 1, 0]), [], 'm1');
    centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0, 0]), [], 'm1');

    const classifiable = centroid.getActiveClassifiableCategories('m1');
    expect(classifiable.map((c) => c.id)).toEqual([a.id, b.id]); // sort_order order, not save order
    expect(Array.from(classifiable[0].embedding)).toEqual([1, 0, 0]);
    expect(Array.from(classifiable[1].embedding)).toEqual([0, 1, 0]);
  });

  it('getActiveClassifiableCategories omits an active category with no embedding yet', () => {
    const a = categories.createCategory('A');
    categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });
    expect(centroid.getActiveClassifiableCategories('m1')).toHaveLength(0);
  });

  it('getActiveClassifiableCategories omits a category whose embedding came from a DIFFERENT model', () => {
    const a = categories.createCategory('A');
    categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });
    centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0]), [], 'old-model');

    expect(centroid.getActiveClassifiableCategories('new-model')).toHaveLength(0);
    expect(centroid.getActiveClassifiableCategories('old-model')).toHaveLength(1);
  });
});

describe('commitAutoClassification / commitAutoClassifications', () => {
  it('assigns an uncategorized session, placing it FIRST in the category', () => {
    const existing = sessions.createSession({ id: 'existing', name: 'Existing', model: 'gpt-4', systemPrompt: '' });
    const cat = categories.createCategory('React');
    setSessionCategoryRow(existing.id, cat.id);
    const s = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });

    const assigned = centroid.commitAutoClassification(s.id, cat.id);

    expect(assigned).toBe(cat.id);
    const raw = db
      .getDb()
      .prepare('SELECT id FROM sessions WHERE category_id = ? ORDER BY sort_order ASC')
      .all(cat.id) as Array<{ id: string }>;
    expect(raw.map((r) => r.id)).toEqual(['s1', 'existing']);
  });

  it('returns null and never overrides an already-categorized session', () => {
    const s = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const manual = categories.createCategory('Manual');
    const auto = categories.createCategory('Auto');
    setSessionCategoryRow(s.id, manual.id);

    expect(centroid.commitAutoClassification(s.id, auto.id)).toBeNull();
    expect(sessions.getSession(s.id)?.categoryId).toBe(manual.id);
  });

  it('commitAutoClassifications assigns each in one batch, excluding any that lost the race to a manual move', () => {
    const cat = categories.createCategory('React');
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const manual = categories.createCategory('Manual');
    setSessionCategoryRow(s2.id, manual.id); // s2 already categorized before the batch runs

    const assigned = centroid.commitAutoClassifications([
      { sessionId: s1.id, categoryId: cat.id },
      { sessionId: s2.id, categoryId: cat.id },
    ]);

    expect(assigned).toEqual([s1.id]);
    expect(sessions.getSession(s1.id)?.categoryId).toBe(cat.id);
    expect(sessions.getSession(s2.id)?.categoryId).toBe(manual.id); // untouched
  });
});

describe('centroid folding & rebuilding (embedding_count)', () => {
  it('foldSessionIntoCategoryCentroid averages the session vector in and increments embedding_count', () => {
    const a = categories.createCategory('Work');
    categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });
    centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0]), [], 'm1');

    centroid.foldSessionIntoCategoryCentroid(a.id, new Float32Array([0, 1]));

    const [classifiable] = centroid.getActiveClassifiableCategories('m1');
    // Un-normalized mean of [1,0] and [0,1] is [0.5,0.5]; normalized is [~0.707, ~0.707].
    expect(classifiable.embedding[0]).toBeCloseTo(Math.SQRT1_2, 5);
    expect(classifiable.embedding[1]).toBeCloseTo(Math.SQRT1_2, 5);
  });

  it('foldSessionIntoCategoryCentroid is a no-op when the category has no embedding yet', () => {
    const a = categories.createCategory('Work');
    expect(() => centroid.foldSessionIntoCategoryCentroid(a.id, new Float32Array([1, 0]))).not.toThrow();
    expect(centroid.getActiveClassifiableCategories('m1')).toHaveLength(0);
  });

  it('foldSessionsIntoCategoryCentroid batches several sessions into one update, same result as folding one by one', () => {
    const a = categories.createCategory('Work');
    categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });
    centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0, 0]), [], 'm1');

    centroid.foldSessionsIntoCategoryCentroid(a.id, [new Float32Array([0, 1, 0]), new Float32Array([0, 0, 1])]);

    const [classifiable] = centroid.getActiveClassifiableCategories('m1');
    expect(classifiable.embedding[0]).toBeCloseTo(classifiable.embedding[1], 5);
    expect(classifiable.embedding[1]).toBeCloseTo(classifiable.embedding[2], 5);
  });

  it('rebuildCategoryCentroid averages the seed with every member, count = members.length + 1', () => {
    const a = categories.createCategory('Work');
    categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });

    centroid.rebuildCategoryCentroid(
      a.id,
      new Float32Array([1, 0, 0]),
      [new Float32Array([0, 1, 0]), new Float32Array([0, 0, 1])],
      'm1',
    );

    const [classifiable] = centroid.getActiveClassifiableCategories('m1');
    // Mean of [1,0,0],[0,1,0],[0,0,1] is [1/3,1/3,1/3]; direction-only after normalizing.
    expect(classifiable.embedding[0]).toBeCloseTo(classifiable.embedding[1], 5);
    expect(classifiable.embedding[1]).toBeCloseTo(classifiable.embedding[2], 5);
  });

  it('getCategoryMemberSessionTexts returns only the given category’s sessions with a real first exchange', () => {
    const cat = categories.createCategory('Work');
    const other = categories.createCategory('Other');
    const member = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    setSessionCategoryRow(member.id, cat.id);
    messages.addMessage({ id: 'm1', sessionId: member.id, role: 'user', content: 'hi' });
    messages.addMessage({ id: 'm2', sessionId: member.id, role: 'assistant', content: 'hello' });
    const emptyMember = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    setSessionCategoryRow(emptyMember.id, cat.id); // no messages — excluded
    const otherMember = sessions.createSession({ id: 's3', name: 'S3', model: 'gpt-4', systemPrompt: '' });
    setSessionCategoryRow(otherMember.id, other.id);
    messages.addMessage({ id: 'm3', sessionId: otherMember.id, role: 'user', content: 'unrelated' });

    expect(centroid.getCategoryMemberSessionTexts(cat.id)).toEqual([{ userMsg: 'hi', aiMsg: 'hello' }]);
  });

  it('getCategoryMemberSessionTexts bounds to `limit` MOST-RECENTLY-ACTIVE members, not every member ever assigned', () => {
    const cat = categories.createCategory('Work');
    const older = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    setSessionCategoryRow(older.id, cat.id);
    messages.addMessage({ id: 'm1', sessionId: older.id, role: 'user', content: 'older' });
    const newer = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    setSessionCategoryRow(newer.id, cat.id);
    messages.addMessage({ id: 'm2', sessionId: newer.id, role: 'user', content: 'newer' });
    // Both messages land at ~the same real timestamp in a synchronous test —
    // force a real, controlled ordering the same way the FTS tests do.
    db.getDb().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(1000, 'm1');
    db.getDb().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(2000, 'm2');

    expect(centroid.getCategoryMemberSessionTexts(cat.id, 1)).toEqual([{ userMsg: 'newer', aiMsg: '' }]);
    expect(centroid.getCategoryMemberSessionTexts(cat.id, 2).map((t) => t.userMsg).sort()).toEqual(['newer', 'older']);
  });

  it('getCategoryMemberSessionTexts defaults to CATEGORY_CENTROID_MAX_MEMBERS, not every member ever assigned', () => {
    const cat = categories.createCategory('Work');
    const raw = db.getDb();
    const total = CATEGORY_CENTROID_MAX_MEMBERS + 2;
    for (let i = 0; i < total; i++) {
      const s = sessions.createSession({ id: `s${i}`, name: `S${i}`, model: 'gpt-4', systemPrompt: '' });
      setSessionCategoryRow(s.id, cat.id);
      messages.addMessage({ id: `m${i}`, sessionId: s.id, role: 'user', content: `msg${i}` });
      raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(i, `m${i}`);
    }
    expect(centroid.getCategoryMemberSessionTexts(cat.id)).toHaveLength(CATEGORY_CENTROID_MAX_MEMBERS);
  });

  it('getSessionFirstExchangeText returns null for a session with no messages, the text otherwise', () => {
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    expect(centroid.getSessionFirstExchangeText(s1.id)).toBeNull();

    messages.addMessage({ id: 'm1', sessionId: s1.id, role: 'user', content: 'hi' });
    messages.addMessage({ id: 'm2', sessionId: s1.id, role: 'assistant', content: 'hello' });
    expect(centroid.getSessionFirstExchangeText(s1.id)).toEqual({ userMsg: 'hi', aiMsg: 'hello' });
  });

  it('unfoldSessionFromCategoryCentroid exactly reverses foldSessionIntoCategoryCentroid (raw-sum subtraction)', () => {
    const a = categories.createCategory('Work');
    categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });
    centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0]), [], 'm1');
    const before = centroid.getActiveClassifiableCategories('m1')[0].embedding.slice();

    centroid.foldSessionIntoCategoryCentroid(a.id, new Float32Array([0, 1]));
    centroid.unfoldSessionFromCategoryCentroid(a.id, new Float32Array([0, 1]));

    const after = centroid.getActiveClassifiableCategories('m1')[0].embedding;
    expect(after[0]).toBeCloseTo(before[0], 5);
    expect(after[1]).toBeCloseTo(before[1], 5);
  });

  it('unfoldSessionFromCategoryCentroid is a no-op when only the seed remains (embedding_count <= 1)', () => {
    const a = categories.createCategory('Work');
    categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });
    centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0]), [], 'm1');
    const before = centroid.getActiveClassifiableCategories('m1')[0].embedding.slice();

    centroid.unfoldSessionFromCategoryCentroid(a.id, new Float32Array([0, 1])); // nothing real to remove

    const after = centroid.getActiveClassifiableCategories('m1')[0].embedding;
    expect(Array.from(after)).toEqual(Array.from(before));
  });

  it('unfoldSessionFromCategoryCentroid is a no-op when the category has no embedding yet', () => {
    const a = categories.createCategory('Work');
    expect(() => centroid.unfoldSessionFromCategoryCentroid(a.id, new Float32Array([1, 0]))).not.toThrow();
    expect(centroid.getActiveClassifiableCategories('m1')).toHaveLength(0);
  });
});

describe('getCategoryMemberCount', () => {
  it('counts a category’s currently-assigned sessions', () => {
    const cat = categories.createCategory('Work');
    expect(centroid.getCategoryMemberCount(cat.id)).toBe(0);
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    setSessionCategoryRow(s1.id, cat.id);
    setSessionCategoryRow(s2.id, cat.id);
    expect(centroid.getCategoryMemberCount(cat.id)).toBe(2);
    setSessionCategoryRow(s1.id, null);
    expect(centroid.getCategoryMemberCount(cat.id)).toBe(1);
  });
});

describe('getUnassignedSessionsForClassification', () => {
  it('only returns currently-unassigned sessions, with their first user/assistant message text', () => {
    const other = categories.createCategory('Other');
    const unassigned = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: unassigned.id, role: 'user', content: 'hello there' });
    messages.addMessage({ id: 'm2', sessionId: unassigned.id, role: 'assistant', content: 'hi, how can I help?' });

    const categorized = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm3', sessionId: categorized.id, role: 'user', content: 'irrelevant' });
    setSessionCategoryRow(categorized.id, other.id);

    const result = centroid.getUnassignedSessionsForClassification();

    expect(result).toEqual([{ id: 's1', userMsg: 'hello there', aiMsg: 'hi, how can I help?' }]);
  });

  it('a session with no assistant reply yet gets an empty aiMsg', () => {
    const s = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: s.id, role: 'user', content: 'hello' });

    expect(centroid.getUnassignedSessionsForClassification()).toEqual([{ id: 's1', userMsg: 'hello', aiMsg: '' }]);
  });

  it('limit selects the N LEAST-recently-ACTIVE remaining unassigned sessions, not by sessions.updated_at', () => {
    // "stale": its only message is old, but it was renamed recently (bumps
    // sessions.updated_at without adding real activity).
    const stale = sessions.createSession({ id: 'stale', name: 'Stale', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm-stale', sessionId: stale.id, role: 'user', content: 'long ago' });
    sessions.renameSession(stale.id, 'Stale renamed');

    // "active": never renamed, but its message is recent — must NOT be
    // picked by a limit of 1 (it's the more-recent one, saved for a later batch).
    const active = sessions.createSession({ id: 'active', name: 'Active', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm-active', sessionId: active.id, role: 'user', content: 'just now' });

    // Force a deterministic activity gap regardless of wall-clock speed, and
    // push stale's updated_at WAY past active's message time — proving the
    // ordering below cannot be reading sessions.updated_at.
    const raw = db.getDb();
    raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(1000, 'm-stale');
    raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(2000, 'm-active');
    raw.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(9_999_999, stale.id);

    const result = centroid.getUnassignedSessionsForClassification(1);

    expect(result.map((r) => r.id)).toEqual(['stale']);
  });

  it("repeated limited calls (composing to a 'start'-placement batch) compose the same final order as one unlimited pass", () => {
    const cat = categories.createCategory('React');
    const raw = db.getDb();
    const make = (id: string, activityMs: number) => {
      sessions.createSession({ id, name: id, model: 'gpt-4', systemPrompt: '' });
      messages.addMessage({ id: `m-${id}`, sessionId: id, role: 'user', content: 'hi' });
      raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(activityMs, `m-${id}`);
    };
    // Four sessions, oldest to newest activity.
    make('a', 1000);
    make('b', 1001);
    make('c', 2000);
    make('d', 2001);

    let batch = centroid.getUnassignedSessionsForClassification(1);
    while (batch.length > 0) {
      for (const s of batch) centroid.commitAutoClassification(s.id, cat.id);
      batch = centroid.getUnassignedSessionsForClassification(1);
    }

    const order = (
      db.getDb().prepare('SELECT id FROM sessions WHERE category_id = ? ORDER BY sort_order ASC').all(cat.id) as Array<{ id: string }>
    ).map((r) => r.id);
    expect(order).toEqual(['d', 'c', 'b', 'a']);
  });

  it('an empty pool returns an empty array', () => {
    expect(centroid.getUnassignedSessionsForClassification()).toEqual([]);
  });
});

describe('CentroidRebuildScheduler (via ensureCategoryEmbeddings / scheduleRebuild)', () => {
  const fakeEmbed = (vector: number[]) => (texts: string[]) => Promise.resolve(texts.map(() => Float32Array.from(vector)));

  it('a never-embedded category is rebuilt inline and awaited', async () => {
    const a = categories.createCategory('Work');
    categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });

    await centroid.ensureCategoryEmbeddings({ key: 'local:test-model', embed: fakeEmbed([1, 0]) });

    expect(centroid.getActiveClassifiableCategories('local:test-model')).toHaveLength(1);
  });

  it('a category with an embedding from a DIFFERENT model is scheduled in the background, not awaited inline', async () => {
    const a = categories.createCategory('Work');
    categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });
    centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0]), [], 'old-model');

    await centroid.ensureCategoryEmbeddings({ key: 'new-model', embed: fakeEmbed([0, 1]) });

    // Not usable yet under the new model — the background job hasn't run (debounce hasn't fired).
    expect(centroid.getActiveClassifiableCategories('new-model')).toHaveLength(0);
    // The old vector is still there, just excluded from scoring under the new model.
    expect(centroid.getActiveClassifiableCategories('old-model')).toHaveLength(1);
  });

  it('scheduleRebuild cancels a pending rebuild and restarts it — only the LAST scheduled state is written', async () => {
    vi.useFakeTimers();
    try {
      const a = categories.createCategory('Work');
      categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });
      centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0, 0]), [], 'm1');

      centroid.centroidRebuildScheduler.scheduleRebuild(a.id, { key: 'm1', embed: fakeEmbed([0, 1, 0]) });
      await vi.advanceTimersByTimeAsync(100); // well before the 500ms debounce fires
      // Superseded before it ever ran — reschedule with a different result.
      centroid.centroidRebuildScheduler.scheduleRebuild(a.id, { key: 'm1', embed: fakeEmbed([0, 0, 1]) });
      await vi.advanceTimersByTimeAsync(600);

      const [classifiable] = centroid.getActiveClassifiableCategories('m1');
      // Rebuilt from seed [1,0,0] + the SECOND scheduled member [0,0,1] — never the first.
      expect(classifiable.embedding[1]).toBeCloseTo(0, 5);
      expect(classifiable.embedding[2]).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('onStatusChange reports the pending count on schedule and completion, and the unsubscribe stops further notifications', async () => {
    const a = categories.createCategory('Work');
    categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });
    centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0]), [], 'old-model');

    const seen: number[] = [];
    const unsubscribe = centroid.centroidRebuildScheduler.onStatusChange((n) => seen.push(n));

    centroid.centroidRebuildScheduler.scheduleRebuild(a.id, { key: 'new-model', embed: fakeEmbed([0, 1]) }, 0);
    await new Promise((resolve) => setTimeout(resolve, 20)); // let the 0ms-debounced run complete

    expect(seen).toEqual([1, 0]); // scheduled (1 pending), then completed (back to 0)

    unsubscribe();
    centroid.centroidRebuildScheduler.scheduleRebuild(a.id, { key: 'new-model', embed: fakeEmbed([1, 1]) }, 0);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(seen).toEqual([1, 0]); // unchanged — unsubscribed before this second round
  });
});
