import { describe, expect, it, beforeEach } from 'vitest';
import type Database from 'better-sqlite3';
import {
  buildLikePattern,
  buildMatchPredicate,
  buildSnippet,
  groupSearchResults,
  resetFtsBrokenForTests,
  searchChatContent,
} from './messages.search.data.js';

describe('buildMatchPredicate', () => {
  it('returns null for empty or whitespace-only queries', () => {
    expect(buildMatchPredicate('')).toBeNull();
    expect(buildMatchPredicate('   ')).toBeNull();
  });

  it('falls back to LIKE for 1- and 2-char queries (trigrams need 3+)', () => {
    expect(buildMatchPredicate('a')).toEqual({ kind: 'like', pattern: '%a%' });
    expect(buildMatchPredicate('ab')).toEqual({ kind: 'like', pattern: '%ab%' });
  });

  it('wraps a ≥3-char query in ONE double-quoted FTS string literal', () => {
    expect(buildMatchPredicate('abc')).toEqual({ kind: 'fts', match: '"abc"' });
    expect(buildMatchPredicate('hello world')).toEqual({ kind: 'fts', match: '"hello world"' });
  });

  it('doubles embedded double quotes — the only escape a string literal needs', () => {
    expect(buildMatchPredicate('a"b')).toEqual({ kind: 'fts', match: '"a""b"' });
    expect(buildMatchPredicate('say "hi" now')).toEqual({ kind: 'fts', match: '"say ""hi"" now"' });
  });

  it('passes all other special characters through verbatim (literal inside a string)', () => {
    expect(buildMatchPredicate('C++ (fast) * 50%')).toEqual({ kind: 'fts', match: '"C++ (fast) * 50%"' });
  });
});

describe('buildLikePattern', () => {
  it('wraps the query in %…%', () => {
    expect(buildLikePattern('plain')).toBe('%plain%');
  });

  it('escapes LIKE wildcards (backslash first, then % and _)', () => {
    expect(buildLikePattern('a%b')).toBe('%a\\%b%');
    expect(buildLikePattern('a_b')).toBe('%a\\_b%');
    expect(buildLikePattern('a\\b')).toBe('%a\\\\b%');
  });
});

describe('buildSnippet', () => {
  it('returns null for no match or an empty/whitespace query', () => {
    expect(buildSnippet('hello world', 'zebra')).toBeNull();
    expect(buildSnippet('hello world', '')).toBeNull();
    expect(buildSnippet('hello world', '  ')).toBeNull();
  });

  it('clips both sides with ellipses around the match (radius 40)', () => {
    const content = 'A'.repeat(50) + 'needle' + 'B'.repeat(50);
    expect(buildSnippet(content, 'needle')).toBe('…' + 'A'.repeat(40) + 'needle' + 'B'.repeat(40) + '…');
  });

  it('clips only the side that extends past the text', () => {
    const content = 'x'.repeat(10) + 'needle' + 'y'.repeat(100);
    expect(buildSnippet(content, 'needle')).toBe('x'.repeat(10) + 'needle' + 'y'.repeat(40) + '…');
  });

  it('returns the full content when nothing is cut', () => {
    const content = 'short text with needle';
    expect(buildSnippet(content, 'needle')).toBe(content);
  });

  it('matches case-insensitively and honours a custom radius', () => {
    const content = 'abc NEEDLE defg';
    expect(buildSnippet(content, 'needle', 5)).toBe(content);
    expect(buildSnippet(content, 'needle', 3)).toBe('…bc NEEDLE de…');
  });
});

describe('groupSearchResults', () => {
  it('builds one hit per session, in count order, with a snippet from its first matching row', () => {
    const counts = [
      { sessionId: 's1', n: 2 },
      { sessionId: 's2', n: 1 },
    ];
    // rows are deliberately NOT in count order — the join must follow counts.
    const rows = [
      { sessionId: 's2', content: 'second zebra text' },
      { sessionId: 's1', content: 'zebra zebra text' },
    ];
    expect(groupSearchResults(counts, rows, 'zebra')).toEqual([
      { sessionId: 's1', matchCount: 2, snippet: 'zebra zebra text' },
      { sessionId: 's2', matchCount: 1, snippet: 'second zebra text' },
    ]);
  });

  it('returns snippet: null for a session with counts but no row in the snippet window', () => {
    expect(groupSearchResults([{ sessionId: 's9', n: 10 }], [], 'zebra')).toEqual([
      { sessionId: 's9', matchCount: 10, snippet: null },
    ]);
  });
});

interface FakeCall {
  kind: 'fts' | 'like';
  shape: 'count' | 'rows';
  param: string;
}

interface FakeDbOptions {
  ftsCounts?: Array<{ sessionId: string; n: number }>;
  ftsRows?: Array<{ sessionId: string; content: string }>;
  likeCounts?: Array<{ sessionId: string; n: number }>;
  likeRows?: Array<{ sessionId: string; content: string }>;
  ftsShouldThrow?: boolean;
}

/** Minimal stand-in for the better-sqlite3 handle: the code under test only
 *  ever calls `prepare(sql).all(param)`, and the SQL strings identify the
 *  mechanism (FTS `MATCH` vs `LIKE`) and shape (count vs snippet rows). */
const makeFakeDb = (options: FakeDbOptions = {}) => {
  const calls: FakeCall[] = [];
  const fake = {
    calls,
    prepare: (sql: string) => {
      const kind: 'fts' | 'like' = sql.includes('MATCH') ? 'fts' : 'like';
      const shape: 'count' | 'rows' = sql.includes('COUNT(*)') ? 'count' : 'rows';
      return {
        all: (param: string) => {
          calls.push({ kind, shape, param });
          if (kind === 'fts' && options.ftsShouldThrow) {
            throw new Error('simulated FTS runtime failure');
          }
          if (kind === 'fts') return shape === 'count' ? (options.ftsCounts ?? []) : (options.ftsRows ?? []);
          return shape === 'count' ? (options.likeCounts ?? []) : (options.likeRows ?? []);
        },
      };
    },
  };
  return fake;
};

const asDb = (fake: ReturnType<typeof makeFakeDb>): Database.Database => fake as unknown as Database.Database;

describe('searchChatContent — FTS/LIKE degradation', () => {
  beforeEach(() => {
    resetFtsBrokenForTests();
  });

  it('runs one FTS count and one FTS rows query for a ≥3-char query and groups the hits', () => {
    const fake = makeFakeDb({
      ftsCounts: [{ sessionId: 's1', n: 3 }],
      ftsRows: [{ sessionId: 's1', content: 'the needle is here' }],
    });
    const hits = searchChatContent(asDb(fake), 'needle');
    expect(hits).toEqual([{ sessionId: 's1', matchCount: 3, snippet: 'the needle is here' }]);
    expect(fake.calls.map((c) => c.kind)).toEqual(['fts', 'fts']);
    expect(fake.calls.map((c) => c.shape)).toEqual(['count', 'rows']);
  });

  it('uses LIKE for a 2-char query without ever touching the FTS path', () => {
    const fake = makeFakeDb({
      likeCounts: [{ sessionId: 's1', n: 1 }],
      likeRows: [{ sessionId: 's1', content: 'needle' }],
    });
    const hits = searchChatContent(asDb(fake), 'ne');
    expect(hits).toEqual([{ sessionId: 's1', matchCount: 1, snippet: 'needle' }]);
    expect(fake.calls.map((c) => c.kind)).toEqual(['like', 'like']);
    expect(fake.calls[0].param).toBe('%ne%');
  });

  it('degrades in place when FTS throws: the SAME call retries with LIKE', () => {
    const fake = makeFakeDb({
      ftsShouldThrow: true,
      likeCounts: [{ sessionId: 's2', n: 1 }],
      likeRows: [{ sessionId: 's2', content: 'fallback needle text' }],
    });
    const hits = searchChatContent(asDb(fake), 'needle');
    expect(hits).toEqual([{ sessionId: 's2', matchCount: 1, snippet: 'fallback needle text' }]);
    // FTS count (threw) → LIKE count → LIKE rows, all within one call.
    expect(fake.calls.map((c) => c.kind)).toEqual(['fts', 'like', 'like']);
  });

  it('skips FTS entirely on every later call once broken (one-shot flag)', () => {
    const breaking = makeFakeDb({ ftsShouldThrow: true });
    searchChatContent(asDb(breaking), 'needle');

    // A FRESH handle: the flag lives in module state, so the next call must
    // go straight to LIKE and never attempt a MATCH query.
    const fresh = makeFakeDb({
      likeCounts: [{ sessionId: 's3', n: 1 }],
      likeRows: [{ sessionId: 's3', content: 'third needle' }],
    });
    const hits = searchChatContent(asDb(fresh), 'needle');
    expect(hits).toEqual([{ sessionId: 's3', matchCount: 1, snippet: 'third needle' }]);
    expect(fresh.calls.map((c) => c.kind)).toEqual(['like', 'like']);
  });

  it('resetFtsBrokenForTests restores the FTS path (test seam)', () => {
    const breaking = makeFakeDb({ ftsShouldThrow: true });
    searchChatContent(asDb(breaking), 'needle');
    const during = makeFakeDb({ ftsShouldThrow: true });
    searchChatContent(asDb(during), 'needle');
    expect(during.calls.map((c) => c.kind)).toEqual(['like', 'like']);

    resetFtsBrokenForTests();

    const recovered = makeFakeDb({
      ftsCounts: [{ sessionId: 's1', n: 1 }],
      ftsRows: [{ sessionId: 's1', content: 'recovered needle' }],
    });
    searchChatContent(asDb(recovered), 'needle');
    expect(recovered.calls.map((c) => c.kind)).toEqual(['fts', 'fts']);
  });

  it('returns [] for an empty query without touching the db at all', () => {
    const fake = makeFakeDb();
    expect(searchChatContent(asDb(fake), '   ')).toEqual([]);
    expect(fake.calls).toEqual([]);
  });
});
