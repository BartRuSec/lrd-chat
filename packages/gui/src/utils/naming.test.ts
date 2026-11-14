import { describe, it, expect } from 'vitest';
import { nextNewChatNumber, isNewChatName } from './naming';
import type { Session } from '../types';

const makeSession = (name: string): Session => ({
  id: name,
  name,
  model: '',
  systemPrompt: '',
  categoryId: null,
  pinned: false,
  createdAt: 1,
  updatedAt: 1,
});

describe('nextNewChatNumber', () => {
  it('returns 1 when there are no sessions', () => {
    expect(nextNewChatNumber([])).toBe(1);
  });

  it('counts only names matching /^New Chat #\\d+$/', () => {
    const sessions = [
      makeSession('New Chat #1'),
      makeSession('New Chat #2'),
      makeSession('My Chat'),
      makeSession('New Chat'), // bare name is NOT counted
    ];
    expect(nextNewChatNumber(sessions)).toBe(3);
  });

  it('ignores renamed titles that merely start with "New Chat"', () => {
    const sessions = [makeSession('New Chat #1 something'), makeSession('New Chat')];
    expect(nextNewChatNumber(sessions)).toBe(1);
  });
});

describe('isNewChatName', () => {
  it('is true for the deferred "New Chat" name', () => {
    expect(isNewChatName('New Chat')).toBe(true);
  });

  it('is true for numbered "+" chats', () => {
    expect(isNewChatName('New Chat #42')).toBe(true);
  });

  it('is false for renamed titles', () => {
    expect(isNewChatName('How to bake a cake')).toBe(false);
    expect(isNewChatName('My Chat')).toBe(false);
  });

  it('is false for a "New Chat" name that is not exactly the deferred/numbered form', () => {
    expect(isNewChatName('New Chat #1 something')).toBe(false);
  });
});
