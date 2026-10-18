import { describe, it, expect } from 'vitest';
import { formatGenerationError } from './generationErrors';

describe('formatGenerationError', () => {
  it('prefixes the HTTP status when the backend reported one', () => {
    expect(formatGenerationError('unauthorized', 401)).toBe('Error 401: Authentication failed. Check your API key.');
    expect(formatGenerationError('rate-limited', 429)).toBe('Error 429: Rate limit exceeded. Please wait and try again.');
  });

  it('returns a bare sentence for non-HTTP categories', () => {
    expect(formatGenerationError('unreachable')).toBe('AI server is not running. Start it and check the endpoint.');
    expect(formatGenerationError('empty-messages')).toBe('There are no messages to send.');
  });

  it('explains a response timeout and points to the setting', () => {
    expect(formatGenerationError('timeout')).toContain('Settings → Connection');
  });

  it('falls back to the generic message for an unknown kind', () => {
    // The kind crosses IPC, so a newer main process could send one this
    // build does not know about.
    expect(formatGenerationError('nonsense' as never)).toBe('Something went wrong. Please try again.');
  });
});
