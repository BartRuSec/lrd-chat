import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@lrdchat': resolve(__dirname, '../shared/src'),
      '@lrdchat/constants': resolve(__dirname, '../shared/src/constants.ts'),
    },
  },
  test: {
    globals: true,
    include: ['src/**/*.test.ts', '../shared/src/**/*.test.ts'],
    passWithNoTests: true,
  },
});
