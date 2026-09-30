import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    build: {
      outDir: 'dist/main',
      lib: {
        entry: resolve(__dirname, 'packages/electron/src/main.ts'),
        formats: ['cjs'],
      },
      rollupOptions: {
        external: ['electron'],
      },
    },
    resolve: {
      alias: {
        '@lrdchat': resolve(__dirname, 'packages/shared/src'),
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
        '@lrdchat': resolve(__dirname, 'packages/shared/src'),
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
        // sessionStore is deliberately dynamic-imported in settingsStore to break
        // the settingsStore↔chatStore↔sessionStore cycle, but it is also statically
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
        '@lrdchat': resolve(__dirname, 'packages/shared/src'),
      },
    },
    plugins: [react()],
  },
})
