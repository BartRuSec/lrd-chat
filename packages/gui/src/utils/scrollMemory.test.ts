import { describe, it, expect, beforeEach } from 'vitest';
import { getScrollPosition, setScrollPosition } from './scrollMemory';

beforeEach(() => localStorage.clear());

describe('scrollMemory', () => {
  it('opens at the bottom (null) for a session never scrolled', () => {
    expect(getScrollPosition('s1')).toBeNull();
  });

  it('remembers a scrolled-up position per session', () => {
    setScrollPosition('s1', 420.4);
    setScrollPosition('s2', 10);
    expect(getScrollPosition('s1')).toBe(420);
    expect(getScrollPosition('s2')).toBe(10);
  });

  it('null clears the entry (user is back at the bottom)', () => {
    setScrollPosition('s1', 420);
    setScrollPosition('s1', null);
    expect(getScrollPosition('s1')).toBeNull();
  });

  it('keeps only the most recently touched entries', () => {
    for (let i = 0; i < 210; i++) setScrollPosition(`s${i}`, i + 1);
    expect(getScrollPosition('s0')).toBeNull();
    expect(getScrollPosition('s209')).toBe(210);
    expect(Object.keys(JSON.parse(localStorage.getItem('lrd-chat-scroll') ?? '{}'))).toHaveLength(200);
  });

  it('survives corrupt or unavailable storage', () => {
    localStorage.setItem('lrd-chat-scroll', '{not json');
    expect(getScrollPosition('s1')).toBeNull();
    expect(() => setScrollPosition('s1', 5)).not.toThrow();
    expect(getScrollPosition('s1')).toBe(5);
  });
});
