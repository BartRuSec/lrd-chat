import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    build: {
      outDir: 'dist/main',
      lib: {
        // `embeddingsWorker` is a second entry, not a separate electron-vite
        // build target (there isn't one for `utilityProcess`) — Vite's lib
        // mode accepts a `{name: path}` map and emits one output file per
        // entry into the same `outDir`, so `embeddingsWorker.js` lands right
        // next to `main.js` where `utilityProcess.fork()` expects to find it
        // (see `embeddings/embeddings.local.ts`'s `getWorker`).
        entry: {
          main: resolve(__dirname, 'packages/electron/src/main.ts'),
          embeddingsWorker: resolve(__dirname, 'packages/electron/src/embeddings/embeddings.worker.ts'),
        },
        formats: ['cjs'],
      },
      rollupOptions: {
        external: ['electron'],
      },
    },
    resolve: {
      alias: {
        '@lrd-chat/shared': resolve(__dirname, 'packages/shared/src'),
      },
    },
  },
  preload: {
    build: {
      outDir: 'dist/preload',
      lib: {
        entry: resolve(__dirname, 'packages/electron/src/preload.ts'),
        formats: ['cjs'],
      },
      rollupOptions: {
        external: ['electron'],
      },
    },
    // The preload now imports a VALUE from the shared package (the stream
    // channel name), not just erased types, so it needs the alias too.
    resolve: {
      alias: {
        '@lrd-chat/shared': resolve(__dirname, 'packages/shared/src'),
      },
    },
  },
  renderer: {
    root: 'packages/gui',
    base: './',
    publicDir: resolve(__dirname, 'packages/electron/assets/icons'),
    build: {
      outDir: 'dist/renderer',
      emptyOutDir: true,
      rollupOptions: {
        input: resolve(__dirname, 'packages/gui/index.html'),
        // sessionStore is deliberately dynamic-imported in connectionStore to break
        // the connectionStore↔chatStore↔sessionStore cycle, but it is also statically
        // imported, so Rollup notes it won't be split into a lazy chunk. That is
        // expected and harmless — filter out this specific warning.
        onwarn(warning, defaultHandler) {
          if (
            warning.message?.includes('dynamic import will not move module') &&
            warning.message?.includes('sessionStore')
          ) {
            return;
          }
          defaultHandler(warning);
        },
      },
    },
    resolve: {
      alias: {
        '@lrd-chat/shared': resolve(__dirname, 'packages/shared/src'),
      },
    },
    plugins: [react()],
  },
})
