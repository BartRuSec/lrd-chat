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
import { setSessionCategoryRow, getSessionCountInCategory } from './sessions.data.js';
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
