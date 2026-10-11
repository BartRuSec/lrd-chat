import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MAX_ACTIVE_CLASSIFY_CATEGORIES } from '@lrd-chat/shared/constants';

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
 * Same `better-sqlite3` → `node:sqlite` shim as `db.test.ts` — duplicated
 * per this repo's existing convention (`vi.mock`/`vi.hoisted` are hoisted
 * per test file by Vitest, so a shared helper module wouldn't work here).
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
import * as categories from './categories.js';
import { getCategoriesByIds } from './categories.data.js';
import * as sessions from '../sessions/sessions.js';
import { setSessionCategoryRow } from '../sessions/sessions.data.js';
import * as messages from '../messages/messages.data.js';
import * as centroid from '../classification/classification.centroid.js';

let tmpDir: string;
let dbFile: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-categories-data-test-'));
  dbFile = path.join(tmpDir, 'test.db');
  db.setDbPathForTests(dbFile);
});

afterEach(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('categories', () => {
  it('createCategory appends at the end — first category lands at sort_order 0 (MAX → NULL guard)', () => {
    const a = categories.createCategory('Alpha');
    const b = categories.createCategory('Beta');
    const c = categories.createCategory('Gamma');
    // v12: new categories are born expanded.
    expect(a.collapsed).toBe(false);
    expect(b.collapsed).toBe(false);
    expect(c.collapsed).toBe(false);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM categories')
      .all() as Array<{ id: string; sort_order: number }>;
    const byId = new Map(raw.map((r) => [r.id, r.sort_order]));
    expect(byId.get(a.id)).toBe(0);
    expect(byId.get(b.id)).toBe(1);
    expect(byId.get(c.id)).toBe(2);
    // getAllCategories returns sort_order ASC, id ASC
    expect(categories.getAllCategories().map((x) => x.id)).toEqual([a.id, b.id, c.id]);
  });

  it('createCategory rejects empty / whitespace-only names (nothing written)', () => {
    expect(() => categories.createCategory('')).toThrow('createCategory: name must not be empty');
    expect(() => categories.createCategory('   ')).toThrow('createCategory: name must not be empty');
    expect(categories.getAllCategories()).toHaveLength(0);
  });

  it('createCategory allows duplicate names (distinct ids)', () => {
    const a = categories.createCategory('Work');
    const b = categories.createCategory('Work');
    expect(a.id).not.toBe(b.id);
    expect(categories.getAllCategories().map((x) => x.name)).toEqual(['Work', 'Work']);
  });

  it('renameCategory updates name + updated_at; throws for unknown id', () => {
    const a = categories.createCategory('Alpha');
    const before = Date.now();
    const updated = categories.renameCategory(a.id, 'Alpha 2');
    expect(updated).toEqual(expect.objectContaining({ id: a.id, name: 'Alpha 2' }));
    expect(updated.updatedAt).toBeGreaterThanOrEqual(before);
    expect(() => categories.renameCategory('ghost', 'X')).toThrow("renameCategory: unknown category id 'ghost'");
  });

  it('renameCategory rejects empty / whitespace-only names (row untouched)', () => {
    const a = categories.createCategory('Alpha');
    expect(() => categories.renameCategory(a.id, '  ')).toThrow('renameCategory: name must not be empty');
    expect(categories.getCategory(a.id)?.name).toBe('Alpha');
  });

  it('renameCategory nulls out the cached embedding — the Sidebar renames via this path, not setCategoryContent', () => {
    const a = categories.createCategory('Maile');
    categories.setCategoryContent(a.id, { name: a.name, description: '', active: true });
    centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0, 0]), [], 'm1');
    expect(centroid.getCategoriesNeedingEmbedding('m1')).toHaveLength(0);

    categories.renameCategory(a.id, 'Faktury');

    expect(centroid.getCategoriesNeedingEmbedding('m1').map((c) => c.id)).toEqual([a.id]);
  });

  it('reorderCategories rewrites positions 0..n-1 over the provided ids (top-first)', () => {
    const a = categories.createCategory('A');
    const b = categories.createCategory('B');
    const c = categories.createCategory('C');
    categories.reorderCategories([c.id, a.id, b.id]);
    expect(categories.getAllCategories().map((x) => x.id)).toEqual([c.id, a.id, b.id]);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM categories')
      .all() as Array<{ id: string; sort_order: number }>;
    const byId = new Map(raw.map((r) => [r.id, r.sort_order]));
    expect(byId.get(c.id)).toBe(0);
    expect(byId.get(a.id)).toBe(1);
    expect(byId.get(b.id)).toBe(2);
  });

  it('reorderCategories with an unknown id throws in the pre-check, leaving the order untouched', () => {
    const a = categories.createCategory('A');
    const b = categories.createCategory('B');
    expect(() => categories.reorderCategories([b.id, 'ghost', a.id])).toThrow(
      "reorderCategories: unknown category id 'ghost'",
    );
    expect(categories.getAllCategories().map((x) => x.id)).toEqual([a.id, b.id]);
  });

  it('setCategoryCollapsed toggles the persisted flag (true then false)', () => {
    const a = categories.createCategory('Work');
    expect(categories.getCategory(a.id)?.collapsed).toBe(false);

    categories.setCategoryCollapsed(a.id, true);
    expect(categories.getCategory(a.id)?.collapsed).toBe(true);

    categories.setCategoryCollapsed(a.id, false);
    expect(categories.getCategory(a.id)?.collapsed).toBe(false);
    // getAllCategories reflects it too.
    expect(categories.getAllCategories().find((x) => x.id === a.id)?.collapsed).toBe(false);
  });

  it('setCategoryCollapsed with an unknown id throws and writes nothing', () => {
    const a = categories.createCategory('Work');
    expect(() => categories.setCategoryCollapsed('ghost', true)).toThrow(
      "setCategoryCollapsed: unknown category id 'ghost'",
    );
    expect(categories.getAllCategories().map((x) => x.id)).toEqual([a.id]);
    expect(categories.getCategory(a.id)?.collapsed).toBe(false);
  });

  it("deleteCategory('only') keeps the category's sessions (FK ON DELETE SET NULL)", () => {
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const s3 = sessions.createSession({ id: 's3', name: 'S3', model: 'gpt-4', systemPrompt: '' });
    const cat = categories.createCategory('Work');
    const other = categories.createCategory('Other');
    setSessionCategoryRow(s1.id, cat.id);
    setSessionCategoryRow(s2.id, cat.id);
    setSessionCategoryRow(s3.id, other.id);

    categories.deleteCategory(cat.id, 'only');

    expect(categories.getCategory(cat.id)).toBeNull();
    const all = sessions.getAllSessions();
    expect(all).toHaveLength(3);
    expect(all.find((x) => x.id === s1.id)?.categoryId).toBeNull();
    expect(all.find((x) => x.id === s2.id)?.categoryId).toBeNull();
    expect(all.find((x) => x.id === s3.id)?.categoryId).toBe(other.id);
  });

  it("deleteCategory('with-sessions') removes the sessions, their messages and FTS rows; others untouched", () => {
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const top = sessions.createSession({ id: 'top', name: 'Top', model: 'gpt-4', systemPrompt: '' });
    const cat = categories.createCategory('Work');
    setSessionCategoryRow(s1.id, cat.id);
    setSessionCategoryRow(s2.id, cat.id);
    messages.addMessage({ id: 'm1', sessionId: s1.id, role: 'user', content: 'hello work' });
    messages.addMessage({ id: 'm2', sessionId: s2.id, role: 'assistant', content: 'hi there' });
    messages.addMessage({ id: 'm3', sessionId: top.id, role: 'user', content: 'stay safe' });

    categories.deleteCategory(cat.id, 'with-sessions');

    expect(categories.getCategory(cat.id)).toBeNull();
    expect(sessions.getAllSessions().map((x) => x.id)).toEqual(['top']);
    // FTS rows for the deleted sessions are gone; the survivor is still searchable.
    expect(messages.searchSessionsByContent('hello work')).toHaveLength(0);
    expect(messages.searchSessionsByContent('stay safe')).toHaveLength(1);
  });

  it('deleteCategory unknown id throws, nothing deleted', () => {
    const cat = categories.createCategory('Work');
    expect(() => categories.deleteCategory('ghost', 'only')).toThrow("deleteCategory: unknown category id 'ghost'");
    expect(() => categories.deleteCategory('ghost', 'with-sessions')).toThrow(
      "deleteCategory: unknown category id 'ghost'",
    );
    expect(categories.getCategory(cat.id)).not.toBeNull();
  });
});

describe('setCategoryContent', () => {
  it('persists and round-trips name/description/active, bumping updated_at', () => {
    const a = categories.createCategory('Work');
    const before = Date.now();
    const updated = categories.setCategoryContent(a.id, { name: 'Work 2', description: 'client emails', active: true });
    expect(updated).toMatchObject({ name: 'Work 2', description: 'client emails', autoClassifyActive: true });
    expect(updated?.updatedAt).toBeGreaterThanOrEqual(before);
    expect(categories.getCategory(a.id)).toMatchObject({ name: 'Work 2', description: 'client emails', autoClassifyActive: true });
  });

  it('trims name and description', () => {
    const a = categories.createCategory('Work');
    const updated = categories.setCategoryContent(a.id, { name: '  Work  ', description: '  client emails  ', active: false });
    expect(updated).toMatchObject({ name: 'Work', description: 'client emails' });
  });

  it('unknown category id throws', () => {
    expect(() => categories.setCategoryContent('ghost', { name: 'X', description: '', active: false })).toThrow(
      "setCategoryContent: unknown category id 'ghost'",
    );
  });

  it('a name/description change nulls out the cached embedding — lazily recomputed later', () => {
    const a = categories.createCategory('Work');
    centroid.rebuildCategoryCentroid(a.id, new Float32Array([1, 0, 0]), [], 'm1');
    categories.setCategoryContent(a.id, { name: 'Work', description: '', active: true }); // active flips, but name/description are unchanged

    // Unchanged content: the cached embedding survives.
    expect(centroid.getCategoriesNeedingEmbedding('m1')).toHaveLength(0);

    categories.setCategoryContent(a.id, { name: 'Work', description: 'now with a description', active: true });

    // Content changed: the embedding is invalidated, so the category is
    // reported as needing a fresh one again.
    expect(centroid.getCategoriesNeedingEmbedding('m1').map((c) => c.id)).toEqual([a.id]);
  });

  it('rejects activating past MAX_ACTIVE_CLASSIFY_CATEGORIES, leaving the row untouched', () => {
    for (let i = 0; i < MAX_ACTIVE_CLASSIFY_CATEGORIES; i++) {
      const c = categories.createCategory(`Cat ${i}`);
      categories.setCategoryContent(c.id, { name: c.name, description: '', active: true });
    }
    const extra = categories.createCategory('One too many');
    expect(() => categories.setCategoryContent(extra.id, { name: extra.name, description: '', active: true })).toThrow(
      `setCategoryContent: maximum of ${MAX_ACTIVE_CLASSIFY_CATEGORIES} auto-classify categories already reached`,
    );
    expect(categories.getCategory(extra.id)?.autoClassifyActive).toBe(false);
  });

  it('re-saving an already-active category does not count itself against the cap', () => {
    for (let i = 0; i < MAX_ACTIVE_CLASSIFY_CATEGORIES; i++) {
      const c = categories.createCategory(`Cat ${i}`);
      categories.setCategoryContent(c.id, { name: c.name, description: '', active: true });
    }
    const all = categories.getAllCategories();
    // Re-activating (e.g. editing the description) an already-active category
    // must not be blocked by its own row counting toward the cap.
    expect(() =>
      categories.setCategoryContent(all[0].id, { name: all[0].name, description: 'updated', active: true }),
    ).not.toThrow();
  });

  it('getCategoriesByIds returns id/name/description for the matching ids, omitting unknown ones', () => {
    const a = categories.createCategory('Alpha');
    categories.setCategoryContent(a.id, { name: 'Alpha', description: 'about alphas', active: false });
    const b = categories.createCategory('Beta');

    const rows = getCategoriesByIds([a.id, 'ghost', b.id]);
    expect(rows).toEqual([
      { id: a.id, name: 'Alpha', description: 'about alphas' },
      { id: b.id, name: 'Beta', description: '' },
    ]);
  });

  it('getCategoriesByIds returns an empty array for no matches', () => {
    const a = categories.createCategory('Alpha');
    expect(getCategoriesByIds(['ghost'])).toEqual([]);
    expect(getCategoriesByIds([a.id, 'ghost'])).toHaveLength(1);
  });
});
