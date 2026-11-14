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
import * as sessions from './sessions.js';
import { setSessionCategoryRow, setSessionPinnedRow, getSessionCountInCategory, getSessionCategoryId } from './sessions.data.js';
import * as messages from '../messages/messages.data.js';
import * as categories from '../categories/categories.js';

let tmpDir: string;
let dbFile: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-sessions-data-test-'));
  dbFile = path.join(tmpDir, 'test.db');
  db.setDbPathForTests(dbFile);
});

afterEach(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('sessions — sort_order', () => {
  it('createSession lands on top (0 for the first, MIN(sort_order) - 1 after)', () => {
    const a = sessions.createSession({ id: 'a', name: 'A', model: 'gpt-4', systemPrompt: '' });
    const b = sessions.createSession({ id: 'b', name: 'B', model: 'gpt-4', systemPrompt: '' });
    const c = sessions.createSession({ id: 'c', name: 'C', model: 'gpt-4', systemPrompt: '' });
    expect(sessions.getAllSessions().map((s) => s.id)).toEqual([c.id, b.id, a.id]);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions')
      .all() as Array<{ id: string; sort_order: number }>;
    const byId = new Map(raw.map((r) => [r.id, r.sort_order]));
    expect(byId.get('a')).toBe(0);
    expect(byId.get('b')).toBe(-1);
    expect(byId.get('c')).toBe(-2);
  });

  it('getAllSessions orders by sort_order, not updated_at (rename does not move a session)', () => {
    const a = sessions.createSession({ id: 'a', name: 'A', model: 'gpt-4', systemPrompt: '' });
    sessions.createSession({ id: 'b', name: 'B', model: 'gpt-4', systemPrompt: '' });
    sessions.createSession({ id: 'c', name: 'C', model: 'gpt-4', systemPrompt: '' });
    // Bumps a.updated_at to now — under the old ordering this would jump to top.
    sessions.renameSession(a.id, 'Renamed A');
    expect(sessions.getAllSessions().map((s) => s.id)).toEqual(['c', 'b', 'a']);
  });

  it('reorderSessions rewrites positions 0..n-1 over the provided ids (top-first)', () => {
    const a = sessions.createSession({ id: 'a', name: 'A', model: 'gpt-4', systemPrompt: '' });
    const b = sessions.createSession({ id: 'b', name: 'B', model: 'gpt-4', systemPrompt: '' });
    const c = sessions.createSession({ id: 'c', name: 'C', model: 'gpt-4', systemPrompt: '' });
    expect(sessions.getAllSessions().map((s) => s.id)).toEqual([c.id, b.id, a.id]);

    sessions.reorderSessions([a.id, c.id, b.id]);

    expect(sessions.getAllSessions().map((s) => s.id)).toEqual([a.id, c.id, b.id]);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions')
      .all() as Array<{ id: string; sort_order: number }>;
    const byId = new Map(raw.map((r) => [r.id, r.sort_order]));
    expect(byId.get('a')).toBe(0);
    expect(byId.get('c')).toBe(1);
    expect(byId.get('b')).toBe(2);
  });

  it('reorderSessions with a partial list keeps the omitted session on top', () => {
    sessions.createSession({ id: 'a', name: 'A', model: 'gpt-4', systemPrompt: '' });
    sessions.createSession({ id: 'b', name: 'B', model: 'gpt-4', systemPrompt: '' });
    sessions.createSession({ id: 'c', name: 'C', model: 'gpt-4', systemPrompt: '' });
    // Visible order is [C, B, A]; omitting C keeps its negative sort_order ahead.
    sessions.reorderSessions(['a', 'b']);
    expect(sessions.getAllSessions().map((s) => s.id)).toEqual(['c', 'a', 'b']);
  });

  it('reorderSessions with an unknown id throws in the pre-check and leaves the order untouched', () => {
    sessions.createSession({ id: 'a', name: 'A', model: 'gpt-4', systemPrompt: '' });
    sessions.createSession({ id: 'b', name: 'B', model: 'gpt-4', systemPrompt: '' });
    sessions.createSession({ id: 'c', name: 'C', model: 'gpt-4', systemPrompt: '' });

    expect(() => sessions.reorderSessions(['a', 'nope'])).toThrow('unknown session id');

    // The check runs BEFORE the transaction — nothing was written, order unchanged.
    expect(sessions.getAllSessions().map((s) => s.id)).toEqual(['c', 'b', 'a']);
  });

  it('deleting a session preserves the others relative order and values (no renumbering)', () => {
    sessions.createSession({ id: 'a', name: 'A', model: 'gpt-4', systemPrompt: '' });
    sessions.createSession({ id: 'b', name: 'B', model: 'gpt-4', systemPrompt: '' });
    sessions.createSession({ id: 'c', name: 'C', model: 'gpt-4', systemPrompt: '' });
    sessions.createSession({ id: 'd', name: 'D', model: 'gpt-4', systemPrompt: '' });
    sessions.reorderSessions(['c', 'a', 'd', 'b']);
    expect(sessions.getAllSessions().map((s) => s.id)).toEqual(['c', 'a', 'd', 'b']);

    sessions.deleteSession('a');

    expect(sessions.getAllSessions().map((s) => s.id)).toEqual(['c', 'd', 'b']);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions')
      .all() as Array<{ id: string; sort_order: number }>;
    const byId = new Map(raw.map((r) => [r.id, r.sort_order]));
    // Gap at 1 is fine — ordering is by value, not index.
    expect(byId.get('c')).toBe(0);
    expect(byId.get('d')).toBe(2);
    expect(byId.get('b')).toBe(3);
  });
});

describe('forkSession', () => {
  // Seeds session 's' with [user, assistant(tool_calls), user, assistant] —
  // rowids 1..4 — plus an attachment on message 2, so every copy path
  // (message fields, FTS, attachments) has something to exercise.
  const seed = () => {
    sessions.createSession({ id: 's', name: 'Original', model: 'gpt-4', systemPrompt: 'be terse' });
    const m1 = messages.addMessage({ id: 'm1', sessionId: 's', role: 'user', content: 'hi' });
    const m2 = messages.addMessage({
      id: 'm2', sessionId: 's', role: 'assistant', content: 'hello', model: 'gpt-4',
      toolCalls: [{ callId: 'c1', toolName: 'search', serverName: 'srv', status: 'done', result: 'ok' }],
    });
    const m3 = messages.addMessage({ id: 'm3', sessionId: 's', role: 'user', content: 'more' });
    const m4 = messages.addMessage({ id: 'm4', sessionId: 's', role: 'assistant', content: 'more back', model: 'gpt-4' });
    // Pin m2's created_at to a fixed past value so a fork that wrongly
    // re-stamped "now" would be caught (rather than a flaky near-now match).
    const pastCreatedAt = 1_000_000_000_000;
    db.getDb().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(pastCreatedAt, 'm2');
    messages.addAttachment({ id: 'a1', messageId: 'm2', filename: 'note.txt', mimeType: 'text/plain', data: new Uint8Array([1, 2, 3]) });
    db.getDb().prepare("UPDATE attachments SET extracted_text = ?, extracted_by = ? WHERE id = 'a1'").run('extracted!', 'tika');
    return { m1, m2, m3, m4, pastCreatedAt };
  };

  const ftsMessageIds = (sessionId: string): string[] =>
    (db.getDb().prepare('SELECT message_id FROM messages_fts WHERE session_id = ?').all(sessionId) as Array<{ message_id: string }>).map((r) => r.message_id);

  it('prefix mode copies start..anchor inclusive, nothing after (new ids, original content/order)', () => {
    seed();
    const forked = sessions.forkSession({ sourceSessionId: 's', anchorMessageId: 'm2', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    const copied = messages.getMessages(forked.id);
    expect(copied.map((m) => m.content)).toEqual(['hi', 'hello']);
    expect(copied.map((m) => m.role)).toEqual(['user', 'assistant']);
    // New ids — a copy must never reuse the source message's id.
    expect(copied.map((m) => m.id)).not.toContain('m1');
    expect(copied.map((m) => m.id)).not.toContain('m2');
  });

  it('suffix mode copies anchor..end inclusive, nothing before (new ids, original content/order)', () => {
    seed();
    const forked = sessions.forkSession({ sourceSessionId: 's', anchorMessageId: 'm3', mode: 'suffix', newSessionId: 'f2', newName: 'Original (split)' });
    const copied = messages.getMessages(forked.id);
    expect(copied.map((m) => m.content)).toEqual(['more', 'more back']);
    expect(copied.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(copied.map((m) => m.id)).not.toContain('m3');
    expect(copied.map((m) => m.id)).not.toContain('m4');
  });

  it('leaves the original session and its messages untouched (copy, not move)', () => {
    seed();
    sessions.forkSession({ sourceSessionId: 's', anchorMessageId: 'm2', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    expect(messages.getMessages('s').map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4']);
  });

  it('preserves original created_at, model and tool_calls on the copy (not Date.now())', () => {
    const { pastCreatedAt } = seed();
    const forked = sessions.forkSession({ sourceSessionId: 's', anchorMessageId: 'm2', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    const copy = messages.getMessages(forked.id).find((m) => m.role === 'assistant');
    expect(copy?.createdAt).toBe(pastCreatedAt);
    expect(copy?.model).toBe('gpt-4');
    expect(copy?.toolCalls).toEqual([{ callId: 'c1', toolName: 'search', serverName: 'srv', status: 'done', result: 'ok' }]);
  });

  it('mirrors messages_fts for copied user/assistant rows, keyed on the new message id', () => {
    seed();
    const forked = sessions.forkSession({ sourceSessionId: 's', anchorMessageId: 'm2', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    const copiedIds = messages.getMessages(forked.id).map((m) => m.id);
    const ftsIds = ftsMessageIds(forked.id);
    expect(ftsIds.sort()).toEqual([...copiedIds].sort());
    expect(ftsIds).not.toContain('m1');
    expect(ftsIds).not.toContain('m2');
  });

  it('excludes system rows from the messages_fts mirror', () => {
    seed();
    messages.addMessage({ id: 'msys', sessionId: 's', role: 'system', content: '⏹ Generation stopped' });
    const forked = sessions.forkSession({ sourceSessionId: 's', anchorMessageId: 'msys', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    const copiedSystem = messages.getMessages(forked.id).find((m) => m.role === 'system');
    if (!copiedSystem) throw new Error('expected a copied system message');
    expect(ftsMessageIds(forked.id)).not.toContain(copiedSystem.id);
  });

  it('copies attachments with new ids, all columns, re-keyed to the new message id, leaving the original untouched', () => {
    seed();
    const forked = sessions.forkSession({ sourceSessionId: 's', anchorMessageId: 'm2', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    const copiedMessage = messages.getMessages(forked.id).find((m) => m.role === 'assistant');
    if (!copiedMessage) throw new Error('expected a copied assistant message');
    expect(copiedMessage.attachments).toHaveLength(1);
    const copiedAttachment = copiedMessage.attachments?.[0];
    if (!copiedAttachment) throw new Error('expected a copied attachment');
    expect(copiedAttachment.id).not.toBe('a1');
    expect(copiedAttachment.filename).toBe('note.txt');
    expect(copiedAttachment.mimeType).toBe('text/plain');
    expect(copiedAttachment.size).toBe(3);
    const raw = db.getDb().prepare('SELECT extracted_text, extracted_by, message_id FROM attachments WHERE id = ?').get(copiedAttachment.id) as { extracted_text: string; extracted_by: string; message_id: string };
    expect(raw.extracted_text).toBe('extracted!');
    expect(raw.extracted_by).toBe('tika');
    expect(raw.message_id).toBe(copiedMessage.id);
    // Original untouched.
    const original = messages.getMessages('s').find((m) => m.id === 'm2');
    if (!original) throw new Error('expected the original message to still exist');
    expect(original.attachments).toHaveLength(1);
    expect(original.attachments?.[0].id).toBe('a1');
  });

  it('new session copies source model/systemPrompt, stays top-level, and lands at the top of sort_order', () => {
    seed();
    sessions.createSession({ id: 'other', name: 'Other', model: 'gpt-3.5', systemPrompt: '' }); // pushes sort_order lower
    const forked = sessions.forkSession({ sourceSessionId: 's', anchorMessageId: 'm2', mode: 'prefix', newSessionId: 'f1', newName: 'Original (fork)' });
    expect(forked.model).toBe('gpt-4');
    expect(forked.systemPrompt).toBe('be terse');
    expect(forked.categoryId).toBeNull();
    expect(sessions.getAllSessions()[0].id).toBe(forked.id);
  });

  it('throws on an anchor message that does not belong to the given session, writing nothing', () => {
    seed();
    sessions.createSession({ id: 'other', name: 'Other', model: 'gpt-4', systemPrompt: '' });
    const om = messages.addMessage({ id: 'om1', sessionId: 'other', role: 'user', content: 'hi' });
    const sessionsBefore = sessions.getAllSessions().length;

    expect(() =>
      sessions.forkSession({ sourceSessionId: 's', anchorMessageId: om.id, mode: 'prefix', newSessionId: 'f1', newName: 'x' })
    ).toThrow(/anchor message/);

    expect(sessions.getAllSessions().length).toBe(sessionsBefore);
    expect(messages.getMessages('s').length).toBe(4);
  });
});

describe('createSessionFromInput', () => {
  it('generates an id and defaults a missing systemPrompt to an empty string — the session:create IPC shape', () => {
    const created = sessions.createSessionFromInput('Test Session', 'gpt-4');
    expect(created.id).toBeTruthy();
    expect(created.name).toBe('Test Session');
    expect(created.model).toBe('gpt-4');
    expect(created.systemPrompt).toBe('');
  });
});

describe('forkSessionFromInput', () => {
  it('generates a new session id and maps positional args to forkSession — the session:fork IPC shape', () => {
    const source = sessions.createSession({ id: 's', name: 'Original', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: source.id, role: 'user', content: 'hi' });

    const forked = sessions.forkSessionFromInput(source.id, 'm1', 'prefix', 'Forked');

    expect(forked.id).not.toBe(source.id);
    expect(forked.name).toBe('Forked');
  });
});

describe('getSessionCountInCategory', () => {
  it('counts a category’s currently-assigned sessions', () => {
    const cat = categories.createCategory('Work');
    expect(getSessionCountInCategory(cat.id)).toBe(0);
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    setSessionCategoryRow(s1.id, cat.id);
    setSessionCategoryRow(s2.id, cat.id);
    expect(getSessionCountInCategory(cat.id)).toBe(2);
    setSessionCategoryRow(s1.id, null);
    expect(getSessionCountInCategory(cat.id)).toBe(1);
  });
});

describe('setSessionCategoryRow — sort_order placement', () => {
  it('assigns a valid category; getAllSessions reflects it', () => {
    const s = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const cat = categories.createCategory('Work');
    const updated = setSessionCategoryRow(s.id, cat.id);
    expect(updated.categoryId).toBe(cat.id);
    expect(sessions.getAllSessions().find((x) => x.id === s.id)?.categoryId).toBe(cat.id);
  });

  it('with null unassigns (back to top level)', () => {
    const s = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const cat = categories.createCategory('Work');
    setSessionCategoryRow(s.id, cat.id);
    const updated = setSessionCategoryRow(s.id, null);
    expect(updated.categoryId).toBeNull();
    expect(sessions.getSession(s.id)?.categoryId).toBeNull();
  });

  it('unknown session id throws; unknown category id throws (row untouched)', () => {
    const s = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const cat = categories.createCategory('Work');
    expect(() => setSessionCategoryRow('ghost', cat.id)).toThrow(
      "setSessionCategoryRow: unknown session id 'ghost'",
    );
    expect(() => setSessionCategoryRow(s.id, 'ghost')).toThrow(
      "setSessionCategoryRow: unknown category id 'ghost'",
    );
    expect(sessions.getSession(s.id)?.categoryId).toBeNull();
  });

  it('does not bump updated_at (assignment is not activity)', () => {
    const s = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const pre = sessions.getSession(s.id)?.updatedAt;
    const cat = categories.createCategory('Work');
    const updated = setSessionCategoryRow(s.id, cat.id);
    expect(updated.updatedAt).toBe(pre);
    expect(sessions.getSession(s.id)?.updatedAt).toBe(pre);
  });

  it('appends at the END of the destination list (sort_order = MAX + 1)', () => {
    // Two sessions already in the category (sort_order 0, 1 in the flat
    // list); the mover must land AFTER both.
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const mover = sessions.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = categories.createCategory('Work');
    setSessionCategoryRow(s1.id, cat.id);
    setSessionCategoryRow(s2.id, cat.id);

    const updated = setSessionCategoryRow(mover.id, cat.id);

    expect(updated.categoryId).toBe(cat.id);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions WHERE category_id = ? ORDER BY sort_order ASC')
      .all(cat.id) as Array<{ id: string; sort_order: number }>;
    // Reads back LAST inside the category, with sort_order = list MAX + 1.
    expect(raw.map((r) => r.id)).toEqual([s1.id, s2.id, mover.id]);
    expect(raw[2].sort_order).toBe(Math.max(raw[0].sort_order, raw[1].sort_order) + 1);
  });

  it("'start' places the session FIRST in the destination list (sort_order = MIN - 1)", () => {
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const mover = sessions.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = categories.createCategory('Work');
    setSessionCategoryRow(s1.id, cat.id, 'start');
    setSessionCategoryRow(s2.id, cat.id, 'start');

    const updated = setSessionCategoryRow(mover.id, cat.id, 'start');

    expect(updated.categoryId).toBe(cat.id);
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions WHERE category_id = ? ORDER BY sort_order ASC')
      .all(cat.id) as Array<{ id: string; sort_order: number }>;
    // Each 'start' placement lands ahead of everything before it.
    expect(raw.map((r) => r.id)).toEqual([mover.id, s2.id, s1.id]);
    expect(raw[0].sort_order).toBe(Math.min(raw[1].sort_order, raw[2].sort_order) - 1);
  });

  it("'start' outranks every OTHER list too — the global minimum, not just within the category", () => {
    // A top-level session already sits at sort_order 0 (createSession's own
    // MIN - 1 convention). A 'start' category placement must still end up
    // ahead of it globally, or the destination category's own top-level
    // block could, in principle, collide/interleave incorrectly.
    const topLevel = sessions.createSession({ id: 'top', name: 'Top', model: 'gpt-4', systemPrompt: '' });
    const mover = sessions.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = categories.createCategory('Work');

    setSessionCategoryRow(mover.id, cat.id, 'start');

    const raw = db.getDb().prepare('SELECT id, sort_order FROM sessions').all() as Array<{
      id: string;
      sort_order: number;
    }>;
    const byId = new Map(raw.map((r) => [r.id, r.sort_order]));
    expect(byId.get('mover')).toBeLessThan(byId.get(topLevel.id) as number);
  });

  it('to null appends at the end of the top-level subsequence', () => {
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const mover = sessions.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = categories.createCategory('Work');
    setSessionCategoryRow(mover.id, cat.id);
    setSessionCategoryRow(s1.id, cat.id);

    setSessionCategoryRow(mover.id, null);

    // Top level now holds only s2 (s1 moved into the category) — the mover
    // appends AFTER it.
    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions WHERE category_id IS NULL ORDER BY sort_order ASC')
      .all() as Array<{ id: string; sort_order: number }>;
    expect(raw.map((r) => r.id)).toEqual([s2.id, mover.id]);
  });

  it('into an EMPTY category still uses the GLOBAL max (not scoped to that category)', () => {
    // Regression test: `sort_order` is one flat counter across ALL sessions
    // (same convention as createSession/reorderSessions/getAllSessions), so
    // an empty destination category must NOT reset the counter to 0 — that
    // would collide with whatever unrelated session already holds
    // sort_order 0 elsewhere. mover is the only session, so it already
    // holds sort_order 0 (see createSession); moving it must land at the
    // global MAX + 1, i.e. 1.
    const mover = sessions.createSession({ id: 'mover', name: 'Mover', model: 'gpt-4', systemPrompt: '' });
    const cat = categories.createCategory('Empty');

    const updated = setSessionCategoryRow(mover.id, cat.id);

    expect(updated.categoryId).toBe(cat.id);
    const raw = db
      .getDb()
      .prepare('SELECT sort_order FROM sessions WHERE id = ?')
      .get(mover.id) as { sort_order: number };
    expect(raw.sort_order).toBe(1);
  });

  it('into a brand-new EMPTY category never collides with a session in another category', () => {
    // The bug this guards against: moving a session into a freshly created,
    // empty category used to compute sort_order scoped to THAT category
    // (MAX of an empty set = 0), which could equal a sort_order already
    // used by a completely unrelated session sitting in a different
    // category — ambiguous/unstable sidebar ordering. Global MAX + 1 can
    // never collide with any existing row.
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    const catA = categories.createCategory('A');
    setSessionCategoryRow(s1.id, catA.id);
    setSessionCategoryRow(s2.id, catA.id);

    const catB = categories.createCategory('B');
    setSessionCategoryRow(s2.id, catB.id);

    const raw = db
      .getDb()
      .prepare('SELECT id, sort_order FROM sessions')
      .all() as Array<{ id: string; sort_order: number }>;
    const sortOrders = raw.map((r) => r.sort_order);
    expect(new Set(sortOrders).size).toBe(sortOrders.length);
  });
});

describe('getSessionCategoryId (classification guard read)', () => {
  it('returns the category_id of a categorized session', () => {
    const s = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    const cat = categories.createCategory('Work');
    setSessionCategoryRow(s.id, cat.id);
    expect(getSessionCategoryId(s.id)).toBe(cat.id);
  });

  it('returns null for an uncategorized session', () => {
    const s = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    expect(getSessionCategoryId(s.id)).toBeNull();
  });

  it('returns null for an absent session (indistinguishable from uncategorized)', () => {
    expect(getSessionCategoryId('ghost')).toBeNull();
  });
});

describe('setSessionPinnedRow', () => {
  it('pins to the top of the order and clears the category', () => {
    const cat = categories.createCategory('Work');
    const s1 = sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    setSessionCategoryRow(s1.id, cat.id);
    const pinned = setSessionPinnedRow(s1.id, true);
    expect(pinned.pinned).toBe(true);
    expect(pinned.categoryId).toBeNull();
    expect(sessions.getAllSessions().map((s) => s.id)).toEqual(['s1', 's2']);
  });

  it('a newer pin lands above earlier pins; unpin keeps the chat at root', () => {
    sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    sessions.createSession({ id: 's2', name: 'S2', model: 'gpt-4', systemPrompt: '' });
    setSessionPinnedRow('s1', true);
    setSessionPinnedRow('s2', true);
    const all = sessions.getAllSessions();
    expect(all.map((s) => s.id)).toEqual(['s2', 's1']);
    expect(all.every((s) => s.pinned)).toBe(true);
    expect(setSessionPinnedRow('s2', false).pinned).toBe(false);
  });

  it('assigning a category unpins; unknown id throws', () => {
    const cat = categories.createCategory('Work');
    sessions.createSession({ id: 's1', name: 'S1', model: 'gpt-4', systemPrompt: '' });
    setSessionPinnedRow('s1', true);
    expect(setSessionCategoryRow('s1', cat.id).pinned).toBe(false);
    expect(() => setSessionPinnedRow('nope', true)).toThrow();
  });
});
