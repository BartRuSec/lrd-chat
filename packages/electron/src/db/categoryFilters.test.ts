import { describe, expect, it, beforeEach } from 'vitest';
import type Database from 'better-sqlite3';
import { buildLikePattern, buildMatchPredicate, isFtsBroken, markFtsBroken, resetFtsBrokenForTests } from './ftsSearch.js';
import { distinctPhrases, matchedPhraseIndexes, selectMatchingCategory, type FilterCategoryConfig } from './categoryFilters.js';

interface FakeCall {
  sql: string;
  params: Record<string, unknown>;
}

/**
 * A fake DB whose `.prepare(sql).all(params)` inspects the bound `p<idx>`
 * params (built by `matchedPhraseIndexes`) and returns a `{ idx, hit }` row
 * per branch — `hit` determined by whether that branch's bound value is in
 * `hitParams` (the exact FTS-match / LIKE-pattern strings the branch would
 * have searched for). `shouldThrowOnce` simulates one FTS runtime failure on
 * the very first call, mirroring `ftsSearch.test.ts`'s fake-db pattern.
 */
const makeFakeDb = (options: { hitParams?: Set<string>; shouldThrowOnce?: boolean } = {}) => {
  const calls: FakeCall[] = [];
  let callCount = 0;
  const fake = {
    calls,
    prepare: (sql: string) => ({
      all: (params: Record<string, unknown>) => {
        callCount++;
        calls.push({ sql, params });
        if (options.shouldThrowOnce && callCount === 1) throw new Error('simulated FTS runtime failure');
        const rows: Array<{ idx: number; hit: number }> = [];
        for (const [key, value] of Object.entries(params)) {
          const m = /^p(\d+)$/.exec(key);
          if (!m) continue;
          rows.push({ idx: Number(m[1]), hit: options.hitParams?.has(String(value)) ? 1 : 0 });
        }
        return rows.sort((a, b) => a.idx - b.idx);
      },
    }),
  };
  return fake;
};

const asDb = (fake: ReturnType<typeof makeFakeDb>): Database.Database => fake as unknown as Database.Database;

const ftsMatch = (phrase: string): string => {
  const predicate = buildMatchPredicate(phrase);
  if (predicate?.kind !== 'fts') throw new Error(`test setup: expected an FTS predicate for '${phrase}'`);
  return predicate.match;
};

/** The exact LIKE pattern `matchedPhraseIndexes` binds for a phrase forced to
 *  the LIKE branch — whether because it's naturally <3 chars, or because
 *  `ftsBroken`/a thrown error forced every branch to LIKE regardless of
 *  length (both paths compute `buildLikePattern(phrase.trim())`). */
const likePattern = (phrase: string): string => buildLikePattern(phrase.trim());

beforeEach(() => {
  resetFtsBrokenForTests();
});

describe('distinctPhrases', () => {
  it('dedupes across categories by case-insensitive trim, keeping first-seen casing', () => {
    const categories: FilterCategoryConfig[] = [
      { id: 'a', phrases: ['React', ' JSX '], matchMode: 'any' },
      { id: 'b', phrases: ['react', 'Vue'], matchMode: 'any' },
    ];
    expect(distinctPhrases(categories)).toEqual(['React', 'JSX', 'Vue']);
  });

  it('drops empty/whitespace-only phrases', () => {
    expect(distinctPhrases([{ id: 'a', phrases: ['', '  ', 'x'], matchMode: 'any' }])).toEqual(['x']);
  });
});

describe('matchedPhraseIndexes', () => {
  it('runs FTS branches for ≥3-char phrases, one branch per phrase', () => {
    const fake = makeFakeDb({ hitParams: new Set([ftsMatch('alpha'), ftsMatch('beta')]) });
    const matched = matchedPhraseIndexes(asDb(fake), 's1', ['alpha', 'beta', 'gamma']);
    expect(matched).toEqual(new Set([0, 1]));
    expect(fake.calls).toHaveLength(1); // ONE round trip regardless of phrase count
    expect(fake.calls[0].sql).toContain('MATCH');
  });

  it('uses LIKE for a short (<3 char) phrase', () => {
    const fake = makeFakeDb({ hitParams: new Set([likePattern('ab')]) });
    const matched = matchedPhraseIndexes(asDb(fake), 's1', ['ab']);
    expect(matched).toEqual(new Set([0]));
    expect(fake.calls[0].sql).toContain('LIKE');
    expect(fake.calls[0].sql).not.toContain('MATCH');
  });

  it('returns an empty set for an empty phrase list without touching the db', () => {
    const fake = makeFakeDb();
    expect(matchedPhraseIndexes(asDb(fake), 's1', [])).toEqual(new Set());
    expect(fake.calls).toHaveLength(0);
  });

  it('goes straight to LIKE for every branch once ftsBroken is set', () => {
    markFtsBroken();
    const fake = makeFakeDb({ hitParams: new Set([likePattern('alpha')]) });
    const matched = matchedPhraseIndexes(asDb(fake), 's1', ['alpha']);
    expect(matched).toEqual(new Set([0]));
    expect(fake.calls[0].sql).not.toContain('MATCH');
  });

  it('degrades in place on a thrown FTS error: the retry unit is the WHOLE statement, and it marks ftsBroken', () => {
    const fake = makeFakeDb({ shouldThrowOnce: true, hitParams: new Set([likePattern('alpha'), likePattern('beta')]) });
    expect(isFtsBroken()).toBe(false);

    const matched = matchedPhraseIndexes(asDb(fake), 's1', ['alpha', 'beta']);

    expect(matched).toEqual(new Set([0, 1]));
    expect(fake.calls).toHaveLength(2); // first (MATCH) attempt threw, second (LIKE) attempt succeeded
    expect(fake.calls[0].sql).toContain('MATCH');
    expect(fake.calls[1].sql).not.toContain('MATCH');
    expect(isFtsBroken()).toBe(true);

    // A later call, even on a fresh fake, must skip straight to LIKE.
    const fresh = makeFakeDb({ hitParams: new Set([likePattern('alpha')]) });
    matchedPhraseIndexes(asDb(fresh), 's1', ['alpha']);
    expect(fresh.calls[0].sql).not.toContain('MATCH');
  });
});

describe('selectMatchingCategory', () => {
  const hitAlphaBeta = new Set([ftsMatch('alpha'), ftsMatch('beta')]);

  it("'all' mode requires every phrase; 'any' mode requires just one", () => {
    const all = makeFakeDb({ hitParams: hitAlphaBeta });
    expect(
      selectMatchingCategory(asDb(all), 's1', [{ id: 'catAB', phrases: ['alpha', 'beta'], matchMode: 'all' }]),
    ).toBe('catAB');

    const any = makeFakeDb({ hitParams: hitAlphaBeta });
    expect(
      selectMatchingCategory(asDb(any), 's1', [{ id: 'catAC', phrases: ['alpha', 'gamma'], matchMode: 'any' }]),
    ).toBe('catAC');
  });

  it("'all' mode fails when only some phrases match; 'any' mode fails when none do", () => {
    const allFails = makeFakeDb({ hitParams: hitAlphaBeta });
    expect(
      selectMatchingCategory(asDb(allFails), 's1', [{ id: 'catAG', phrases: ['alpha', 'gamma'], matchMode: 'all' }]),
    ).toBeNull();

    const anyFails = makeFakeDb({ hitParams: hitAlphaBeta });
    expect(
      selectMatchingCategory(asDb(anyFails), 's1', [{ id: 'catCD', phrases: ['gamma', 'delta'], matchMode: 'any' }]),
    ).toBeNull();
  });

  it('returns the first matching category in priority (array) order', () => {
    const configs: FilterCategoryConfig[] = [
      { id: 'first', phrases: ['alpha'], matchMode: 'any' },
      { id: 'second', phrases: ['beta'], matchMode: 'any' },
    ];
    const fake = makeFakeDb({ hitParams: hitAlphaBeta });
    expect(selectMatchingCategory(asDb(fake), 's1', configs)).toBe('first');

    // Swapping order flips the winner — priority is purely array order.
    const swapped = [...configs].reverse();
    const fake2 = makeFakeDb({ hitParams: hitAlphaBeta });
    expect(selectMatchingCategory(asDb(fake2), 's1', swapped)).toBe('second');
  });

  it('skips a config with an empty phrase list (never a vacuous "all" match) and falls through to a real match', () => {
    const configs: FilterCategoryConfig[] = [
      { id: 'empty', phrases: [], matchMode: 'all' },
      { id: 'real', phrases: ['alpha'], matchMode: 'any' },
    ];
    const fake = makeFakeDb({ hitParams: hitAlphaBeta });
    expect(selectMatchingCategory(asDb(fake), 's1', configs)).toBe('real');
  });

  it('returns null when no category matches', () => {
    const fake = makeFakeDb({ hitParams: new Set() });
    expect(
      selectMatchingCategory(asDb(fake), 's1', [{ id: 'catX', phrases: ['alpha'], matchMode: 'any' }]),
    ).toBeNull();
  });

  it('returns null immediately for an empty category list, without touching the db', () => {
    const fake = makeFakeDb();
    expect(selectMatchingCategory(asDb(fake), 's1', [])).toBeNull();
    expect(fake.calls).toHaveLength(0);
  });

  it('two categories sharing a phrase (different casing) reuse ONE query branch for it', () => {
    const configs: FilterCategoryConfig[] = [
      { id: 'catX', phrases: ['React'], matchMode: 'any' },
      { id: 'catY', phrases: ['react'], matchMode: 'any' },
    ];
    const fake = makeFakeDb({ hitParams: new Set([ftsMatch('React')]) });
    // Only ONE distinct phrase across both configs → one branch → one `p0` param.
    selectMatchingCategory(asDb(fake), 's1', configs);
    expect(Object.keys(fake.calls[0].params).filter((k) => /^p\d+$/.test(k))).toEqual(['p0']);
  });
});
