import { describe, it, expect } from 'vitest';
import { reorderList } from './reorderList';

describe('reorderList', () => {
  it('moves an item to the top', () => {
    expect(reorderList(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
  });

  it('moves an item to the bottom', () => {
    // Insertion index 3 = after the last element (the item is already removed).
    expect(reorderList(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
  });

  it('moves an item in the middle', () => {
    expect(reorderList(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
  });

  it('returns a copy when from === to (no-op)', () => {
    const list = ['a', 'b', 'c'];
    const result = reorderList(list, 1, 1);
    expect(result).toEqual(list);
    expect(result).not.toBe(list);
  });

  it('returns a copy for out-of-range from', () => {
    const list = ['a', 'b', 'c'];
    expect(reorderList(list, 5, 0)).toEqual(list);
    expect(reorderList(list, -1, 0)).toEqual(list);
  });

  it('returns a copy for out-of-range to', () => {
    const list = ['a', 'b', 'c'];
    expect(reorderList(list, 0, 7)).toEqual(list);
    expect(reorderList(list, 0, -1)).toEqual(list);
  });

  it('does not mutate the input', () => {
    const list = ['a', 'b', 'c'];
    reorderList(list, 0, 2);
    expect(list).toEqual(['a', 'b', 'c']);
  });

  it('works on a single-element list (any index is a no-op copy)', () => {
    expect(reorderList(['only'], 0, 0)).toEqual(['only']);
  });
});
