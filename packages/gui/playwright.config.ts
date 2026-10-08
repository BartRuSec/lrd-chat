import { defineConfig, devices } from '@playwright/test';

/**
 * Single e2e profile — all specs run on the deterministic in-page mock
 * (no live backend, no Electron CDP, no SQLite). Parallel via the
 * `--workers` CLI flag (see package.json `e2e` script).
 */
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
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    actionTimeout: 10000,
    navigationTimeout: 15000,
  },
  webServer: {
    command: 'npx vite --port 5173 --strictPort',
    url: 'http://localhost:5173',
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
