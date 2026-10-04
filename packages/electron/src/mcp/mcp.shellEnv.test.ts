import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as os from 'os';
import { execFile, type ExecException } from 'node:child_process';
import { getAugmentedPath, resetShellEnvCacheForTests } from './mcp.shellEnv.js';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));

const mockExecFile = vi.mocked(execFile);

/** The probed PATH the mock callback returns by default (absolute segments). */
const PROBED = '/usr/bin:/bin:/Users/x/.local/bin';

const processPathSegments = (): string[] => (process.env.PATH ?? '').split(':').filter((s) => s.length > 0);
const segmentsOf = (pathValue: string): string[] => pathValue.split(':');

const unique = (segments: string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const segment of segments) {
    if (segment.length > 0 && !seen.has(segment)) {
      seen.add(segment);
      out.push(segment);
    }
  }
  return out;
};

/**
 * The process PATH segments (duplicates collapsed) must appear in the result
 * in their original relative order — they are always added first, so nothing
 * that resolves today can regress. (A raw prefix check would be flaky because
 * real PATHs contain duplicate segments, which the builder de-duplicates.)
 */
const expectProcessPathFirst = (result: string): void => {
  const processSegments = unique(processPathSegments());
  expect(segmentsOf(result).filter((seg) => processSegments.includes(seg))).toEqual(processSegments);
};

/**
 * `execFile` carries several overloads (file/args/options/callback
 * permutations) that a literal mock arrow function cannot be contextually
 * typed against cleanly — type the implementation ourselves, cast once.
 */
type ExecFileCb = (
  error: ExecException | null,
  stdout: string | Buffer,
  stderr: string | Buffer,
) => void;

const implementExecFile = (
  impl: (_file: string, _args: unknown, _options: unknown, cb: ExecFileCb) => void,
): void => {
  mockExecFile.mockImplementation(impl as typeof execFile);
};

const resolveProbe = (stdout: string): void => {
  implementExecFile((_file, _args, _options, cb) => {
    cb(null, stdout, '');
  });
};

describe('getAugmentedPath', () => {
  beforeEach(() => {
    resetShellEnvCacheForTests();
    mockExecFile.mockReset();
  });

  it('probe success: process PATH first, probed segments included, cached on second call', async () => {
    resolveProbe(`${PROBED}\n`);
    const result = await getAugmentedPath();

    expect(mockExecFile).toHaveBeenCalledTimes(1);
    expectProcessPathFirst(result);
    expect(segmentsOf(result)).toContain('/Users/x/.local/bin');
    expect(segmentsOf(result)).toContain('/usr/bin');

    // Cached — a second call does NOT re-execute the login shell.
    const again = await getAugmentedPath();
    expect(again).toBe(result);
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it('concurrent calls share a single in-flight probe (startup auto-connect dedupe)', async () => {
    implementExecFile((_file, _args, _options, cb) => {
      // Slow-resolving probe — all callers must await the SAME promise.
      setTimeout(() => cb(null, '/opt/probed/bin:/opt/probed-extra/bin', ''), 50);
    });

    const [a, b, c] = await Promise.all([getAugmentedPath(), getAugmentedPath(), getAugmentedPath()]);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(segmentsOf(a)).toContain('/opt/probed/bin');
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it('invalid probe output (no colon) → no throw, static fallbacks present', async () => {
    resolveProbe('this is not a path');
    const result = await getAugmentedPath();
    expect(segmentsOf(result)).toContain('/usr/local/bin');
    expect(segmentsOf(result)).toContain(`${os.homedir()}/.local/bin`);
  });

  it('invalid probe output (non-absolute segments) → no throw, static fallbacks present', async () => {
    resolveProbe('foo bar:/opt/somewhere');
    const result = await getAugmentedPath();
    expect(segmentsOf(result)).not.toContain('foo bar');
    expect(segmentsOf(result)).toContain('/usr/local/bin');
    expect(segmentsOf(result)).toContain(`${os.homedir()}/.local/bin`);
  });

  it('probe error (timeout) → no throw, static fallbacks present', async () => {
    implementExecFile((_file, _args, _options, cb) => {
      cb(new Error('command timed out') as ExecException, '', '');
    });
    const result = await getAugmentedPath();
    expect(segmentsOf(result)).toContain('/usr/local/bin');
    expect(segmentsOf(result)).toContain(`${os.homedir()}/.local/bin`);
  });

  it('win32: the login-shell probe is skipped entirely', async () => {
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    try {
      const result = await getAugmentedPath();
      expect(mockExecFile).not.toHaveBeenCalled();
      expectProcessPathFirst(result);
      expect(segmentsOf(result)).toContain(`${os.homedir()}/.local/bin`);
    } finally {
      platformSpy.mockRestore();
    }
  });

  it('resetShellEnvCacheForTests forces a re-probe on the next call', async () => {
    resolveProbe(PROBED);
    await getAugmentedPath();
    expect(mockExecFile).toHaveBeenCalledTimes(1);

    resetShellEnvCacheForTests();
    await getAugmentedPath();
    expect(mockExecFile).toHaveBeenCalledTimes(2);
  });
});
