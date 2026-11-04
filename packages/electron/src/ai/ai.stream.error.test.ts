import { describe, it, expect } from 'vitest';
import { APICallError } from 'ai';
import { FirstChunkTimeoutError, describeError, toStreamError } from './ai.stream.error.js';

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

describe('describeError', () => {
  it('keeps the HTTP details of an APICallError and the cause chain', () => {
    const error = new APICallError({
      message: 'Bad Request',
      url: 'http://x/v1/chat',
      requestBodyValues: {},
      statusCode: 400,
      responseBody: '{"error":"context too long"}',
      cause: new Error('socket hang up'),
    });
    expect(describeError(error)).toMatchObject({
      name: 'AI_APICallError',
      statusCode: 400,
      url: 'http://x/v1/chat',
      responseBody: '{"error":"context too long"}',
      cause: { message: 'socket hang up' },
    });
  });

  it('describes a non-Error value', () => {
    expect(describeError('boom')).toEqual({ value: 'boom' });
  });
});
