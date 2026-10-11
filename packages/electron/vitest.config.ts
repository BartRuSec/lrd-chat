import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    maxWorkers: 2,
    minWorkers: 1,
    include: ['src/**/*.test.ts', '../shared/src/**/*.test.ts'],
    passWithNoTests: true,
  },
});
