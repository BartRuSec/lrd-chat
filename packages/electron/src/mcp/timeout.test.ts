import { describe, it, expect, vi, afterEach } from 'vitest';
import { withTimeout } from './timeout.js';

describe('withTimeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the value when the promise resolves before the timeout', async () => {
    vi.useFakeTimers();
    const promise = withTimeout(Promise.resolve(42), 100, 'op');
    const result = await promise;
    expect(result).toBe(42);
  });

  it('rethrows when the promise rejects before the timeout', async () => {
    vi.useFakeTimers();
    const err = new Error('nope');
    await expect(withTimeout(Promise.reject(err), 100, 'op')).rejects.toBe(err);
  });

  it('rejects with a timeout error when the timer fires first', async () => {
    vi.useFakeTimers();
    const never = new Promise<number>(() => undefined);
    const promise = withTimeout(never, 50, 'slow op');
    // Attach the reaction BEFORE advancing — an unhandled rejection during
    // the fake-timer flush would leak as an unhandled error.
    const assertion = expect(promise).rejects.toThrow('slow op timed out after 50ms');
    await vi.advanceTimersByTimeAsync(50);
    await assertion;
  });

  it('clears the timer after settlement (no leaked handle)', async () => {
    vi.useFakeTimers();
    await withTimeout(Promise.resolve('done'), 100, 'op');
    // If the timer were still pending, advancing would reject nothing
    // observable here — but the fake-timer registry must be empty.
    expect((vi.getTimerCount() as unknown as number)).toBe(0);
  });
});
