import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@lrd-chat/shared': resolve(__dirname, '../shared/src'),
      '@lrd-chat/shared/constants': resolve(__dirname, '../shared/src/constants.ts'),
    },
  },
  test: {
    globals: true,
    maxWorkers: 2,
    minWorkers: 1,
    include: ['src/**/*.test.ts', '../shared/src/**/*.test.ts'],
    passWithNoTests: true,
  },
});
