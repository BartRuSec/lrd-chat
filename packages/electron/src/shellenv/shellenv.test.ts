import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockShellEnv = vi.fn();
const mockLogWarn = vi.fn();

vi.mock('shell-env', () => ({ shellEnv: mockShellEnv }));
vi.mock('../logging/logging.js', () => ({
  createLogger: () => ({ warn: mockLogWarn, error: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

const { mergeShellEnv, loadLoginShellEnv } = await import('./shellenv.js');

describe('mergeShellEnv', () => {
  it('adds missing keys but never overwrites ones the process already has', () => {
    const target: NodeJS.ProcessEnv = { HOME: '/launchd/home', PATH: '/usr/bin' };
    mergeShellEnv(target, { HOME: '/shell/home', JAVA_HOME: '/jdk', PATH: '/usr/bin' });
    expect(target.HOME).toBe('/launchd/home');
    expect(target.JAVA_HOME).toBe('/jdk');
  });

  it('puts the shell PATH first and keeps process-only segments', () => {
    const target: NodeJS.ProcessEnv = { PATH: '/usr/bin:/opt/only-process' };
    mergeShellEnv(target, { PATH: '/Users/me/bin:/usr/bin:/opt/homebrew/bin' });
    expect(target.PATH).toBe('/Users/me/bin:/usr/bin:/opt/homebrew/bin:/opt/only-process');
  });

  it('ignores keys that are not identifiers (leftovers of multi-line values)', () => {
    const target: NodeJS.ProcessEnv = {};
    mergeShellEnv(target, { 'not a key': 'x', '-----BEGIN KEY-----': '', OK_KEY: '1' });
    expect(Object.keys(target)).toEqual(['OK_KEY']);
  });
});

describe('loadLoginShellEnv', () => {
  const originalPath = process.env.PATH;

  beforeEach(() => {
    mockShellEnv.mockReset();
    mockLogWarn.mockReset();
  });

  afterEach(() => {
    process.env.PATH = originalPath;
    delete process.env.LRD_TEST_SHELLENV;
    vi.useRealTimers();
  });

  it('merges the shell environment into process.env', async () => {
    mockShellEnv.mockResolvedValue({ PATH: '/from/shell', LRD_TEST_SHELLENV: 'yes' });
    await loadLoginShellEnv();
    expect(process.env.LRD_TEST_SHELLENV).toBe('yes');
    expect(process.env.PATH?.startsWith('/from/shell')).toBe(true);
  });

  it('logs and resolves when the shell fails', async () => {
    mockShellEnv.mockRejectedValue(new Error('boom'));
    await expect(loadLoginShellEnv()).resolves.toBeUndefined();
    expect(mockLogWarn).toHaveBeenCalledOnce();
  });

  it('gives up on a shell that never answers', async () => {
    vi.useFakeTimers();
    mockShellEnv.mockReturnValue(new Promise(() => {}));
    const done = loadLoginShellEnv();
    await vi.advanceTimersByTimeAsync(5000);
    await expect(done).resolves.toBeUndefined();
    expect(mockLogWarn).toHaveBeenCalledOnce();
  });
});
