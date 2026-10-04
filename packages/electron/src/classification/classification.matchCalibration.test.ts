import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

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

/** Same shim as `classification.centroid.test.ts` — `better-sqlite3` can't load under plain Node in unit tests. */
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
import { checkCalibrationEligibility, runCalibration } from './classification.matchCalibration.js';

let tmpDir: string;
let dbFile: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-calibration-test-'));
  dbFile = path.join(tmpDir, 'test.db');
  db.setDbPathForTests(dbFile);
});

afterEach(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const makeSession = (id: string, categoryId: string, tag: string): void => {
  sessions.createSession({ id, name: id, model: 'gpt-4', systemPrompt: '' });
  setSessionCategoryRow(id, categoryId);
  messages.addMessage({ id: `${id}-u`, sessionId: id, role: 'user', content: `about ${tag} topic` });
};

/** Deterministic 2D embedding: text mentioning "CatA" -> [1,0], "CatB" -> [0,1]. Lets every score be computed by hand. */
const fakeEmbed = (texts: string[]): Promise<Float32Array[]> =>
  Promise.resolve(texts.map((t) => Float32Array.from(t.includes('CatA') ? [1, 0] : t.includes('CatB') ? [0, 1] : [0.5, 0.5])));

describe('checkCalibrationEligibility', () => {
  it('ineligible with no categorized sessions at all', () => {
    expect(checkCalibrationEligibility().eligible).toBe(false);
  });

  it('ineligible with only one qualifying category, however many sessions it has', () => {
    const a = categories.createCategory('CatA');
    categories.setCategoryContent(a.id, { name: 'CatA', description: '', active: true });
    for (let i = 0; i < 20; i++) makeSession(`a${i}`, a.id, 'CatA');

    const result = checkCalibrationEligibility();
    expect(result.eligible).toBe(false);
    expect(result.qualifyingCategoryCount).toBe(1);
  });

  it('a category below the per-category minimum does not count as qualifying', () => {
    const a = categories.createCategory('CatA');
    categories.setCategoryContent(a.id, { name: 'CatA', description: '', active: true });
    const b = categories.createCategory('CatB');
    categories.setCategoryContent(b.id, { name: 'CatB', description: '', active: true });
    for (let i = 0; i < 10; i++) makeSession(`a${i}`, a.id, 'CatA');
    makeSession('b0', b.id, 'CatB'); // only 1 — below CALIBRATION_MIN_SESSIONS_PER_CATEGORY

    const result = checkCalibrationEligibility();
    expect(result.eligible).toBe(false);
    expect(result.qualifyingCategoryCount).toBe(1);
  });

  it('an inactive category is never counted, even with plenty of sessions', () => {
    const a = categories.createCategory('CatA');
    categories.setCategoryContent(a.id, { name: 'CatA', description: '', active: true });
    const b = categories.createCategory('CatB'); // never activated
    for (let i = 0; i < 10; i++) makeSession(`a${i}`, a.id, 'CatA');
    for (let i = 0; i < 10; i++) makeSession(`b${i}`, b.id, 'CatB');

    const result = checkCalibrationEligibility();
    expect(result.eligible).toBe(false);
    expect(result.qualifyingCategoryCount).toBe(1);
  });

  it('eligible once 2+ qualifying categories reach the total-session minimum', () => {
    const a = categories.createCategory('CatA');
    categories.setCategoryContent(a.id, { name: 'CatA', description: '', active: true });
    const b = categories.createCategory('CatB');
    categories.setCategoryContent(b.id, { name: 'CatB', description: '', active: true });
    for (let i = 0; i < 10; i++) makeSession(`a${i}`, a.id, 'CatA');
    for (let i = 0; i < 10; i++) makeSession(`b${i}`, b.id, 'CatB');

    const result = checkCalibrationEligibility();
    expect(result.eligible).toBe(true);
    expect(result.qualifyingCategoryCount).toBe(2);
    expect(result.totalLabeledSessions).toBe(20);
  });
});

describe('runCalibration', () => {
  it('returns { eligible: false } without touching the embeddings backend when data is insufficient', async () => {
    const embed = vi.fn(fakeEmbed);
    const outcome = await runCalibration({ key: 'test-model', embed }, 0.8, 0.005);
    expect(outcome).toEqual({ eligible: false });
    expect(embed).not.toHaveBeenCalled();
  });

  it('two perfectly-separable categories: every session scores itself a perfect 1.0, 0.0 runner-up', async () => {
    const a = categories.createCategory('CatA');
    categories.setCategoryContent(a.id, { name: 'CatA', description: '', active: true });
    const b = categories.createCategory('CatB');
    categories.setCategoryContent(b.id, { name: 'CatB', description: '', active: true });
    for (let i = 0; i < 10; i++) makeSession(`a${i}`, a.id, 'CatA');
    for (let i = 0; i < 10; i++) makeSession(`b${i}`, b.id, 'CatB');

    const outcome = await runCalibration({ key: 'test-model', embed: fakeEmbed }, 0.8, 0.005);
    expect(outcome.eligible).toBe(true);
    if (!outcome.eligible) return;

    expect(outcome.result.sampleSize).toBe(20);
    expect(outcome.result.proposedThreshold).toBeCloseTo(1, 5);
    // Every candidate margin (0 and 1) achieves the same 20/0/0 split — the tie-break
    // picks the LARGER, safer margin.
    expect(outcome.result.proposedMargin).toBeCloseTo(1, 5);
    expect(outcome.result.proposed).toEqual({ correct: 20, wrong: 0, skipped: 0 });
    // The user's current (default) floor/margin also happen to pass every session here.
    expect(outcome.result.current).toEqual({ correct: 20, wrong: 0, skipped: 0 });
  });

  it('never mutates a category centroid or a session assignment — purely read-only', async () => {
    const a = categories.createCategory('CatA');
    categories.setCategoryContent(a.id, { name: 'CatA', description: '', active: true });
    const b = categories.createCategory('CatB');
    categories.setCategoryContent(b.id, { name: 'CatB', description: '', active: true });
    for (let i = 0; i < 10; i++) makeSession(`a${i}`, a.id, 'CatA');
    for (let i = 0; i < 10; i++) makeSession(`b${i}`, b.id, 'CatB');

    const before = db.getDb().prepare('SELECT id, embedding, embedding_model, embedding_count FROM categories ORDER BY id').all();
    const sessionsBefore = db.getDb().prepare('SELECT id, category_id FROM sessions ORDER BY id').all();

    await runCalibration({ key: 'test-model', embed: fakeEmbed }, 0.8, 0.005);

    const after = db.getDb().prepare('SELECT id, embedding, embedding_model, embedding_count FROM categories ORDER BY id').all();
    const sessionsAfter = db.getDb().prepare('SELECT id, category_id FROM sessions ORDER BY id').all();
    expect(after).toEqual(before);
    expect(sessionsAfter).toEqual(sessionsBefore);
  });
});
