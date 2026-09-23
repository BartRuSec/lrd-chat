import { describe, it, expect } from 'vitest';
import { generateSessionTitle, isTooShortOrGeneric } from './title';

describe('generateSessionTitle (language-agnostic heuristic on the user message)', () => {
  it('keeps the first words of a question', async () => {
    const title = await generateSessionTitle('How do I configure nginx server?');
    expect(title).not.toBe('New Chat');
    expect(title.toLowerCase()).toContain('nginx');
  });

  it('keeps the first words of an imperative command', async () => {
    const title = await generateSessionTitle('Write a bash script for backups');
    expect(title).not.toBe('New Chat');
    expect(title.toLowerCase()).toContain('bash');
  });

  it('falls back to the first meaningful phrase of a general message', async () => {
    const title = await generateSessionTitle('Best way to cook pasta');
    expect(title).not.toBe('New Chat');
    expect(title.toLowerCase()).toContain('pasta');
  });

  it('returns "New Chat" when nothing is extractable', async () => {
    const title = await generateSessionTitle('hi');
    expect(title).toBe('New Chat');
  });

  it('truncates long titles to 45 characters', async () => {
    const title = await generateSessionTitle('Configuration management automation orchestration infrastructure deployment');
    expect(title.length).toBeLessThanOrEqual(45);
  });
});

describe('isTooShortOrGeneric', () => {
  it('flags generic labels', () => {
    expect(isTooShortOrGeneric('New Chat')).toBe(true);
    expect(isTooShortOrGeneric('Help')).toBe(true);
  });

  it('accepts a descriptive title', () => {
    expect(isTooShortOrGeneric('Python TypeError handling')).toBe(false);
  });
});
