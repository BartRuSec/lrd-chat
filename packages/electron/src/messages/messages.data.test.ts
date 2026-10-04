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

// Sessions haven't moved out of db/db.js yet (a later phase of the backend
// reorg) — this file legitimately imports both until then.
import * as db from '../db/db.js';
import * as sessions from '../sessions/sessions.js';
import * as messages from './messages.data.js';
import { resetFtsBrokenForTests } from './messages.search.data.js';

let tmpDir: string;
let dbFile: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-messages-data-test-'));
  dbFile = path.join(tmpDir, 'test.db');
  db.setDbPathForTests(dbFile);
});

afterEach(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('deleteMessagesFrom', () => {
  const seed = () => {
    sessions.createSession({ id: 's', name: 'Original', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: 's', role: 'user', content: 'hi' });
    messages.addMessage({ id: 'm2', sessionId: 's', role: 'assistant', content: 'hello' });
    messages.addMessage({ id: 'm3', sessionId: 's', role: 'user', content: 'more' });
    messages.addMessage({ id: 'm4', sessionId: 's', role: 'assistant', content: 'more back' });
  };

  const ftsMessageIds = (sessionId: string): string[] =>
    (db.getDb().prepare('SELECT message_id FROM messages_fts WHERE session_id = ?').all(sessionId) as Array<{ message_id: string }>).map((r) => r.message_id);

  it('deletes the anchor message and everything after it, leaving earlier rows untouched', () => {
    seed();
    messages.deleteMessagesFrom('s', 'm3');
    expect(messages.getMessages('s').map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('deleting the very first message empties the session', () => {
    seed();
    messages.deleteMessagesFrom('s', 'm1');
    expect(messages.getMessages('s')).toEqual([]);
  });

  it('removes the deleted range from messages_fts too', () => {
    seed();
    messages.deleteMessagesFrom('s', 'm3');
    expect(ftsMessageIds('s').sort()).toEqual(['m1', 'm2']);
  });

  it('cascades to delete attachments on the deleted range (FK ON DELETE CASCADE, no orphaned blobs)', () => {
    seed();
    messages.addAttachment({ id: 'a1', messageId: 'm3', filename: 'note.txt', mimeType: 'text/plain', data: new Uint8Array([1, 2, 3]) });
    messages.deleteMessagesFrom('s', 'm3');
    const remaining = db.getDb().prepare('SELECT id FROM attachments WHERE id = ?').get('a1');
    expect(remaining).toBeUndefined();
  });

  it('leaves another session entirely untouched', () => {
    seed();
    sessions.createSession({ id: 'other', name: 'Other', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'o1', sessionId: 'other', role: 'user', content: 'hi there' });
    messages.deleteMessagesFrom('s', 'm3');
    expect(messages.getMessages('other').map((m) => m.id)).toEqual(['o1']);
  });

  it('throws on an anchor message that does not belong to the given session, deleting nothing', () => {
    seed();
    sessions.createSession({ id: 'other', name: 'Other', model: 'gpt-4', systemPrompt: '' });
    const om = messages.addMessage({ id: 'om1', sessionId: 'other', role: 'user', content: 'hi' });

    expect(() => messages.deleteMessagesFrom('s', om.id)).toThrow(/anchor message/);

    expect(messages.getMessages('s').length).toBe(4);
    expect(messages.getMessages('other').length).toBe(1);
  });
});

describe('messages — tool_calls round-trip', () => {
  it('addMessage persists toolCalls, getMessages parses them back', () => {
    const session = sessions.createSession({ id: 's-tools', name: 'S', model: 'gpt-4', systemPrompt: '' });
    const toolCalls = [
      { callId: 'call_1', toolName: 'echo_server__echo', serverName: 'Echo Server', status: 'done' as const, result: '42' },
      { callId: 'call_2', toolName: 'echo_server__fail', serverName: 'Echo Server', status: 'error' as const, error: 'boom' },
    ];
    messages.addMessage({ id: 'm1', sessionId: session.id, role: 'assistant', content: 'here you go', toolCalls });

    const loaded = messages.getMessages(session.id);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].toolCalls).toEqual(toolCalls);
  });

  it('a message with no toolCalls round-trips with the field absent', () => {
    const session = sessions.createSession({ id: 's-no-tools', name: 'S', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: session.id, role: 'assistant', content: 'plain answer' });

    const loaded = messages.getMessages(session.id);
    expect(loaded[0].toolCalls).toBeUndefined();
  });

  it('an assistant row can carry tool_calls with empty content (DB layer round-trips whatever status it is given — callers, e.g. finalizeTurn, decide what a settled "calling" status means)', () => {
    const session = sessions.createSession({ id: 's-tools-only', name: 'S', model: 'gpt-4', systemPrompt: '' });
    const toolCalls = [
      { callId: 'call_1', toolName: 'echo_server__echo', serverName: 'Echo Server', status: 'calling' as const },
    ];
    messages.addMessage({ id: 'm1', sessionId: session.id, role: 'assistant', content: '', toolCalls });

    const loaded = messages.getMessages(session.id);
    expect(loaded[0].content).toBe('');
    expect(loaded[0].toolCalls).toEqual(toolCalls);
  });
});

describe('chat content search — FTS5 (real SQLite, node:sqlite shim — no skip)', () => {
  // The ftsBroken flag is module state — reset it between tests so one
  // scenario's degradation can never leak into the next (isolate-safe).
  beforeEach(() => {
    resetFtsBrokenForTests();
  });

  it('addMessage indexes user and assistant rows immediately, excludes system rows', () => {
    const session = sessions.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'hello world from user' });
    messages.addMessage({ id: 'm2', sessionId: session.id, role: 'assistant', content: 'hello world from assistant' });
    messages.addMessage({ id: 'm3', sessionId: session.id, role: 'system', content: '⏹ Generation stopped' });

    const hits = messages.searchSessionsByContent('hello world');
    expect(hits).toHaveLength(1);
    expect(hits[0].sessionId).toBe(session.id);
    expect(hits[0].matchCount).toBe(2);
    expect(hits[0].snippet).toContain('hello world');

    // System markers are never indexed.
    expect(messages.searchSessionsByContent('Generation stopped')).toEqual([]);
  });

  it('deleteSession removes the FTS rows too (explicit BEGIN/COMMIT path)', () => {
    const s1 = sessions.createSession({ id: 's1', name: 'Gone', model: 'gpt-4', systemPrompt: '' });
    const s2 = sessions.createSession({ id: 's2', name: 'Kept', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: s1.id, role: 'user', content: 'delete-me-phrase here' });
    messages.addMessage({ id: 'm2', sessionId: s2.id, role: 'user', content: 'keep-me-phrase here' });
    expect(messages.searchSessionsByContent('delete-me-phrase')).toHaveLength(1);

    sessions.deleteSession(s1.id);

    expect(messages.searchSessionsByContent('delete-me-phrase')).toEqual([]);
    expect(messages.searchSessionsByContent('keep-me-phrase')).toHaveLength(1);
    expect(sessions.getSession(s1.id)).toBeNull();
  });

  it('matches a substring inside a word via the trigram index', () => {
    const session = sessions.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'hello world' });
    const hits = messages.searchSessionsByContent('ell');
    expect(hits).toHaveLength(1);
    expect(hits[0].matchCount).toBe(1);
  });

  it('a 2-char query falls back to LIKE and still finds the row', () => {
    const session = sessions.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'hello world' });
    const hits = messages.searchSessionsByContent('wo');
    expect(hits).toHaveLength(1);
    expect(hits[0].sessionId).toBe(session.id);
  });

  it('is case-insensitive in both directions', () => {
    const session = sessions.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'Hello world' });
    expect(messages.searchSessionsByContent('HELLO')).toHaveLength(1);
    expect(messages.searchSessionsByContent('hello')).toHaveLength(1);
  });

  it('requires phrase adjacency (true substring, not a word set)', () => {
    const sa = sessions.createSession({ id: 'sa', name: 'A', model: 'gpt-4', systemPrompt: '' });
    const sb = sessions.createSession({ id: 'sb', name: 'B', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: sa.id, role: 'user', content: 'foo bar together' });
    messages.addMessage({ id: 'm2', sessionId: sb.id, role: 'user', content: 'foo baz bar' });
    const hits = messages.searchSessionsByContent('foo bar');
    expect(hits).toHaveLength(1);
    expect(hits[0].sessionId).toBe('sa');
    expect(hits[0].matchCount).toBe(1);
  });

  it('handles special characters without FTS syntax errors', () => {
    const session = sessions.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'C++ (fast) * 50%' });
    const hits = messages.searchSessionsByContent('C++ (fast) * 50%');
    expect(hits).toHaveLength(1);
    expect(hits[0].snippet).toContain('C++');
  });

  it('finds content that contains double quotes (""-doubling escape)', () => {
    const session = sessions.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'say "hi there" now' });
    const hits = messages.searchSessionsByContent('say "hi there" now');
    expect(hits).toHaveLength(1);
    expect(hits[0].snippet).toContain('hi there');
  });

  it('empty and whitespace-only queries return no hits', () => {
    const session = sessions.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'anything' });
    expect(messages.searchSessionsByContent('')).toEqual([]);
    expect(messages.searchSessionsByContent('   ')).toEqual([]);
  });

  it('returns matchCount and a snippet from the FIRST matching message (rowid order)', () => {
    const session = sessions.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'first zebra crossing text' });
    messages.addMessage({ id: 'm2', sessionId: session.id, role: 'user', content: 'second zebra crossing text' });
    messages.addMessage({ id: 'm3', sessionId: session.id, role: 'user', content: 'unrelated text' });
    const hits = messages.searchSessionsByContent('zebra crossing');
    expect(hits).toHaveLength(1);
    expect(hits[0].sessionId).toBe(session.id);
    expect(hits[0].matchCount).toBe(2);
    expect(hits[0].snippet).toContain('zebra crossing');
    expect(hits[0].snippet).toContain('first');
  });

  it('searches 10,000 seeded messages in < 2000 ms (inverted index, not a scan)', { timeout: 20000 }, () => {
    const needle = 'needle-phrase-xyz';
    // The distinctive phrase appears in exactly 5 messages — one per session.
    const needleSessions = new Set([7, 23, 42, 55, 91]);
    for (let i = 0; i < 100; i += 1) {
      const session = sessions.createSession({ id: `scale-s${i}`, name: `Scale ${i}`, model: 'gpt-4', systemPrompt: '' });
      for (let j = 0; j < 100; j += 1) {
        const content =
          needleSessions.has(i) && j === 50
            ? `Filling line fifty with the ${needle} for session ${i}.`
            : `Filling line ${j} of session ${i} — deterministic filler text, no needle.`;
        messages.addMessage({
          id: `scale-m${i}-${j}`,
          sessionId: session.id,
          role: j % 2 === 0 ? 'user' : 'assistant',
          content,
        });
      }
    }
    // 100 sessions × 100 messages = 10,000 rows, all through the REAL
    // write path (createSession + addMessage incl. the FTS insert).

    // The clock starts AFTER the seed completes — the seed cost is never
    // counted; the bound is on the search itself.
    const startedAt = performance.now();
    const hits = messages.searchSessionsByContent(needle);
    const durationMs = performance.now() - startedAt;

    const expected = [...needleSessions].map((i) => `scale-s${i}`).sort();
    expect(hits).toHaveLength(5);
    for (const hit of hits) {
      expect(hit.matchCount).toBe(1);
      expect(hit.snippet).toContain(needle);
    }
    expect(hits.map((h) => h.sessionId).sort()).toEqual(expected);
    expect(durationMs).toBeLessThan(2000);
  });
});

describe('getFirstExchangeText / getFirstExchangeTextBatch', () => {
  it('returns the first user message and first assistant reply, ordered by created_at', () => {
    const session = sessions.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: session.id, role: 'user', content: 'first question' });
    messages.addMessage({ id: 'm2', sessionId: session.id, role: 'assistant', content: 'first answer' });
    messages.addMessage({ id: 'm3', sessionId: session.id, role: 'user', content: 'second question' });
    expect(messages.getFirstExchangeText(session.id)).toEqual({ userMsg: 'first question', aiMsg: 'first answer' });
  });

  it('returns null when the session has neither a user nor an assistant message', () => {
    const session = sessions.createSession({ id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '' });
    expect(messages.getFirstExchangeText(session.id)).toBeNull();
  });

  it('getFirstExchangeTextBatch returns one entry per id that has an exchange, skipping the rest', () => {
    const a = sessions.createSession({ id: 'a', name: 'A', model: 'gpt-4', systemPrompt: '' });
    const b = sessions.createSession({ id: 'b', name: 'B', model: 'gpt-4', systemPrompt: '' });
    sessions.createSession({ id: 'c', name: 'C', model: 'gpt-4', systemPrompt: '' });
    messages.addMessage({ id: 'm1', sessionId: a.id, role: 'user', content: 'qa' });
    messages.addMessage({ id: 'm2', sessionId: a.id, role: 'assistant', content: 'aa' });
    messages.addMessage({ id: 'm3', sessionId: b.id, role: 'user', content: 'qb' });
    messages.addMessage({ id: 'm4', sessionId: b.id, role: 'assistant', content: 'ab' });

    const batch = messages.getFirstExchangeTextBatch(['a', 'b', 'c']);
    expect(batch.size).toBe(2);
    expect(batch.get('a')).toEqual({ userMsg: 'qa', aiMsg: 'aa' });
    expect(batch.get('b')).toEqual({ userMsg: 'qb', aiMsg: 'ab' });
    expect(batch.has('c')).toBe(false);
  });
});
