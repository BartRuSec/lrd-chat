import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

export default defineConfig({
  resolve: {
    alias: {
      '@lrdchat/stream': resolve(__dirname, '../shared/src/stream.ts'),
      '@lrdchat/constants': resolve(__dirname, '../shared/src/constants.ts'),
      '@lrdchat': resolve(__dirname, '../shared/src'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    exclude: ['**/e2e/**', '**/dist/**'],
  },
})
