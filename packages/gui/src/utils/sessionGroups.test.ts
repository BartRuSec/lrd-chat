import { describe, it, expect } from 'vitest';
import { buildSessionGroups } from './sessionGroups';
import type { Category, Session } from '../types';

const makeSession = (id: string, over: Partial<Session> = {}): Session => ({
  id,
  name: `Chat ${id}`,
  model: 'gpt-4',
  systemPrompt: '',
  categoryId: null,
  pinned: false,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const makeCategory = (id: string, name: string): Category => ({
  id,
  name,
  description: '',
  collapsed: false,
  autoClassifyActive: false,
  createdAt: 1,
  updatedAt: 1,
});

describe('buildSessionGroups', () => {
  it('no categories → all sessions top-level, input order preserved', () => {
    const a = makeSession('a');
    const b = makeSession('b');
    const c = makeSession('c');

    const { topLevelSessions, groups } = buildSessionGroups([a, b, c], []);

    expect(topLevelSessions).toEqual([a, b, c]);
    expect(groups).toEqual([]);
  });

  it('sessions grouped by categoryId; groups ordered by the categories array order', () => {
    const work = makeCategory('work', 'Work');
    const home = makeCategory('home', 'Home');
    const s1 = makeSession('s1', { categoryId: 'work' });
    const s2 = makeSession('s2', { categoryId: 'home' });
    const s3 = makeSession('s3', { categoryId: 'work' });
    const s4 = makeSession('s4', { categoryId: null });

    // categories order [work, home] — NOT id/creation order
    const { topLevelSessions, groups } = buildSessionGroups([s1, s2, s3, s4], [work, home]);

    expect(topLevelSessions).toEqual([s4]);
    expect(groups.map((g) => g.category.id)).toEqual(['work', 'home']);
    expect(groups[0].sessions.map((s) => s.id)).toEqual(['s1', 's3']);
    expect(groups[1].sessions.map((s) => s.id)).toEqual(['s2']);
  });

  it('within a group: INPUT order is kept (user-defined — no recency sort)', () => {
    const work = makeCategory('work', 'Work');
    // Deliberately a non-recency order: the OLDEST first, ids unsorted.
    const older = makeSession('b-old', { categoryId: 'work', updatedAt: 100 });
    const newer = makeSession('a-new', { categoryId: 'work', updatedAt: 300 });
    const mid = makeSession('m-mid', { categoryId: 'work', updatedAt: 200 });

    const { groups } = buildSessionGroups([older, newer, mid], [work]);

    // The given array order comes out unchanged (a `updatedAt DESC` sort
    // would have produced ['a-new', 'm-mid', 'b-old']).
    expect(groups[0].sessions.map((s) => s.id)).toEqual(['b-old', 'a-new', 'm-mid']);
  });

  it('a session whose categoryId matches no loaded category lands in topLevelSessions (defensive fallback)', () => {
    const work = makeCategory('work', 'Work');
    const orphan = makeSession('orphan', { categoryId: 'deleted-cat' });
    const home = makeSession('home', { categoryId: null });

    const { topLevelSessions, groups } = buildSessionGroups([orphan, home], [work]);

    expect(topLevelSessions).toEqual([orphan, home]);
    expect(groups).toEqual([{ category: work, sessions: [] }]);
  });

  it('empty categories still appear as groups with sessions: [] (header stays visible)', () => {
    const work = makeCategory('work', 'Work');
    const home = makeCategory('home', 'Home');
    const s1 = makeSession('s1', { categoryId: 'work' });

    const { topLevelSessions, groups } = buildSessionGroups([s1], [work, home]);

    expect(topLevelSessions).toEqual([]);
    expect(groups).toEqual([
      { category: work, sessions: [s1] },
      { category: home, sessions: [] },
    ]);
  });

  it('does not mutate the input sessions array', () => {
    const work = makeCategory('work', 'Work');
    const older = makeSession('older', { categoryId: 'work', updatedAt: 1 });
    const newer = makeSession('newer', { categoryId: 'work', updatedAt: 2 });
    const input = [older, newer];

    buildSessionGroups(input, [work]);

    expect(input.map((s) => s.id)).toEqual(['older', 'newer']);
  });

  it('pinned sessions go to pinnedSessions only (never top level or a category), input order kept', () => {
    const work = makeCategory('work', 'Work');
    const a = makeSession('a', { pinned: true });
    const b = makeSession('b');
    const c = makeSession('c', { pinned: true, categoryId: 'work' });
    const result = buildSessionGroups([a, b, c], [work]);
    expect(result.pinnedSessions.map((s) => s.id)).toEqual(['a', 'c']);
    expect(result.topLevelSessions.map((s) => s.id)).toEqual(['b']);
    expect(result.groups[0].sessions).toEqual([]);
  });
});
