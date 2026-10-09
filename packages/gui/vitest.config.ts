import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

export default defineConfig({
  resolve: {
    alias: {
      '@lrd-chat/shared/stream': resolve(__dirname, '../shared/src/stream.ts'),
      '@lrd-chat/shared/constants': resolve(__dirname, '../shared/src/constants.ts'),
      '@lrd-chat/shared': resolve(__dirname, '../shared/src'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    // Hard cap (CLI/agent-proof): the default is cores-1 jsdom workers → OOM.
    maxWorkers: 3,
    minWorkers: 1,
    setupFiles: ['./src/test/setup.ts'],
    // An explicit `exclude` replaces Vitest's default array (which includes
    // node_modules) rather than extending it — restate node_modules here too,
    // or a dependency shipping its own *.test.tsx (e.g. @uiw/react-codemirror)
    // gets picked up and run as if it were part of this project.
    exclude: ['**/node_modules/**', '**/e2e/**', '**/dist/**'],
  },
})
