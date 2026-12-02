import { defineConfig, devices } from '@playwright/test';

/**
 * Single e2e profile — all specs run on the deterministic in-page mock
 * (no live backend, no Electron CDP, no SQLite). Parallel via the
 * `--workers` CLI flag (see package.json `e2e` script).
 */
/**
 * A port of its own, NOT the dev port 5173: `reuseExistingServer` would
 * otherwise latch onto a running `pnpm dev` Vite (a different, Electron-
 * oriented instance) and ~a dozen specs fail for reasons unrelated to the code.
 */
const E2E_PORT = 5183;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // Hard cap even when invoked directly (default = 50% of cores → many Chromiums).
  workers: 3,
  timeout: 120000,
  use: {
    baseURL: `http://localhost:${E2E_PORT}`,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    actionTimeout: 10000,
    navigationTimeout: 15000,
  },
  webServer: {
    command: `npx vite --port ${E2E_PORT} --strictPort`,
    url: `http://localhost:${E2E_PORT}`,
    reuseExistingServer: true,
    timeout: 60000,
    stdout: 'pipe',
  },
  projects: [
    {
      name: 'mock',
      fullyParallel: true,
      use: { ...devices['Desktop Mac'] },
    },
  ],
  reporter: [
    ['list'],
    ['json', { outputFile: 'test-results/e2e-report.json' }],
  ],
});
