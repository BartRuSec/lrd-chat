import { describe, it, expect } from 'vitest';
import { FirstChunkTimeoutError, toStreamError } from './ai.stream.error.js';

describe('toStreamError', () => {
  it('classifies a first-chunk timeout as `timeout`, not `aborted`', () => {
    expect(toStreamError(new FirstChunkTimeoutError(300))).toEqual({
      kind: 'timeout',
      raw: 'No response from the AI endpoint within 300s',
    });
  });

  it('still classifies an AbortError as `aborted`', () => {
    expect(toStreamError(new DOMException('stopped', 'AbortError')).kind).toBe('aborted');
  });
});
