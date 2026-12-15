import tseslint from 'typescript-eslint';
import reactPlugins from 'eslint-plugin-react-hooks';

/**
 * F4.1 — import-boundary rules (ctx/arch-debt/04, phase F4.1).
 *
 * Everything below runs in **warn** mode for now; the starting point is
 * captured in `ctx/arch-debt/baseline-F4.1.md` and will be ratcheted to
 * error level as the violations are fixed (F4.2/F4.3/F4.4/F4.5).
 *
 * - Electron module entry points: from outside `packages/electron/src/<m>/`,
 *   only the module entry `<m>.ts` and `<m>/*.types.ts` may be imported.
 *   `ELECTRON_INTERNAL_FILES` lists every internal (non-entry, non-types)
 *   file of the business modules; importing any of them from outside its
 *   own folder is flagged. `db/` is data-access infra, not a business
 *   module — its public surface is `db.ts` (connection) + `transaction.ts`
 *   (`withTransaction`); only `migrate`/`schema`/`migrations` are internal.
 * - Documented `.data` read exceptions — deliberate and ENFORCED as scoped
 *   allowances in the "documented `.data` read exceptions" blocks below (see
 *   classification/AGENTS.md, mcp/AGENTS.md); they are not debt to resolve:
 *     classification/**                            -> categories/categories.data.ts, sessions/sessions.data.ts, messages/messages.data.ts
 *     mcp/mcp.data.ts                              -> settings/settings.data.ts
 *     main.ts (composition root)                   -> mcp/mcp.data.ts
 *   Unit tests (`*.test.ts`) may import any internal file; in module folders
 *   they still may not import `ipc/`.
 * - `modules` -> `ipc/` IS enforced (added in F4.2b, once the last such
 *   import — the `ipc/ipc.notify.ts` notify cycle — was broken by moving the
 *   notifier to the `notify/` leaf). `ipc/` -> modules stays allowed;
 *   main.ts (composition root) and preload.ts (build-entry shim) are not
 *   business modules and stay exempt.
 */
const ELECTRON_INTERNAL_FILES = [
  // ai/ (entry: ai.ts, types: ai.types.ts)
  '**/ai/ai.completion.js',
  '**/ai/ai.connection.js',
  '**/ai/ai.mcp.tools.js',
  '**/ai/ai.probes.js',
  '**/ai/ai.request.js',
  '**/ai/ai.stream.error.js',
  // categories/ (entry: categories.ts, types: categories.types.ts)
  '**/categories/categories.data.js',
  '**/categories/categories.embedding.data.js',
  '**/categories/categories.embedding.js',
  // classification/ (entry: classification.ts)
  '**/classification/classification.calibration.js',
  '**/classification/classification.centroid.js',
  '**/classification/classification.classifier.js',
  // db/ internals — db.ts + transaction.ts are the data-access surface
  '**/db/migrate.js',
  '**/db/schema/baseSchema.js',
  '**/db/migrations/*',
  // embeddings/ (entry: embeddings.ts)
  '**/embeddings/embeddings.api.js',
  '**/embeddings/embeddings.local.js',
  '**/embeddings/embeddings.protocol.js',
  '**/embeddings/embeddings.worker.js',
  // files/ (entry: files.ts)
  '**/files/files.io.js',
  '**/files/files.mime.js',
  // mcp/ (entry: mcp.ts)
  '**/mcp/mcp.artifacts.js',
  '**/mcp/mcp.capabilities.js',
  '**/mcp/mcp.data.js',
  '**/mcp/mcp.manager.js',
  '**/mcp/mcp.manager.internals.js',
  '**/mcp/mcp.shell.js',
  '**/mcp/mcp.workspace.js',
  // messages/ (entry: messages.ts, types: messages.types.ts)
  '**/messages/messages.data.js',
  '**/messages/messages.recovery.js',
  '**/messages/messages.search.data.js',
  // sessions/ (entry: sessions.ts, types: sessions.types.ts)
  '**/sessions/sessions.category.js',
  '**/sessions/sessions.data.js',
  '**/sessions/sessions.titling.js',
  // settings/ (entry: settings.ts, types: settings.types.ts)
  '**/settings/settings.data.js',
  // turns/ (entry: turns.ts)
  '**/turns/turns.persist.js',
  '**/turns/turns.post.js',
].map((group) => ({
  group: [group],
  message: `${group.replace('**/', '')} is internal to its module — from outside, import the module entry (<m>.ts) or a *.types.ts file instead (F4.1 module boundary).`,
}));

/** `ELECTRON_INTERNAL_FILES` minus the internal files a scope is explicitly allowed to import (documented exceptions). */
const internalFilesExcept = (...allowed) =>
  ELECTRON_INTERNAL_FILES.filter((p) => !allowed.includes(p.group[0]));

const NO_IPC_FROM_MODULES = {
  group: ['**/ipc/**'],
  message: 'Business modules must not import from ipc/ — ipc/ is the dumb registration layer; the data:changed broadcast lives in the notify/ leaf (F4.2b).',
};

const MODULE_FOLDER_TESTS = [
  'ai', 'categories', 'classification', 'embeddings', 'files', 'mcp', 'messages', 'notify', 'sessions', 'settings', 'turns',
].map((m) => `packages/electron/src/${m}/**/*.test.{ts,tsx}`);

/** Atomic Design tiers compose downward only: atoms <- molecules <- organisms <- layouts. */
const tierForbidden = (tiers) =>
  tiers.map((tier) => ({
    group: [`**/components/${tier}/**`],
    message: `Atomic Design: this component tier may only compose components from LOWER tiers — importing from components/${tier}/ is an upward dependency (F4.1).`,
  }));

export default tseslint.config(
  {
    ignores: [
      'node_modules/',
      'dist/',
      'out/',
      'build/',
      'coverage/',
      'test-results/',
      '**/dist/',
      '**/out/',
      '**/*.config.{js,ts,mjs}',
      '**/playwright.config.*',
      '**/vitest.config.*',
      '**/vite.config.*',
      '**/electron.vite.config.*',
      '**/coverage/lcov-report/**',
      '**/coverage/**/block-navigation.js',
      '**/coverage/**/prettify.js',
      '**/coverage/**/sorter.js',
      '**/coverage/**/style.css',
    ],
  },
  {
    extends: [
      ...tseslint.configs.recommended,
    ],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      // Warn mode until the remaining `any`s are typed out — see
      // ctx/arch-debt/baseline-F4.1.md (F4.1). Ratchet to error after.
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-non-null-assertion': 'warn',
    },
  },
  {
    // Electron business-module entry points (see F4.1 header comment).
    files: ['packages/electron/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['warn', { patterns: ELECTRON_INTERNAL_FILES }],
    },
  },
  {
    // F4.2b — business modules must not import from `ipc/`. The notify
    // cycle (modules -> `ipc/ipc.notify.ts`) was the last such import; the
    // `data:changed` broadcast now lives in the `notify/` leaf, which the
    // modules depend on as an interface. `ipc/` -> modules stays allowed,
    // and main.ts (composition root) / preload.ts (build-entry shim) are
    // not business modules — hence scoped to the module folders only.
    //
    // NOTE: this block re-declares `no-restricted-imports`, so it MUST carry
    // the F4.1 `ELECTRON_INTERNAL_FILES` patterns too — a flat-config block
    // replaces the whole rule for its `files` scope, it does not merge
    // patterns (the bug this comment replaces: F4.1 was silently off for
    // every module folder). Same for the F4.2d block below.
    files: [
      'packages/electron/src/ai/**/*.{ts,tsx}',
      'packages/electron/src/categories/**/*.{ts,tsx}',
      'packages/electron/src/classification/**/*.{ts,tsx}',
      'packages/electron/src/embeddings/**/*.{ts,tsx}',
      'packages/electron/src/files/**/*.{ts,tsx}',
      'packages/electron/src/mcp/**/*.{ts,tsx}',
      'packages/electron/src/messages/**/*.{ts,tsx}',
      'packages/electron/src/notify/**/*.{ts,tsx}',
      'packages/electron/src/sessions/**/*.{ts,tsx}',
      'packages/electron/src/settings/**/*.{ts,tsx}',
      'packages/electron/src/turns/**/*.{ts,tsx}',
    ],
    rules: {
      'no-restricted-imports': ['warn', {
        patterns: [
          ...ELECTRON_INTERNAL_FILES,
          {
            group: ['**/ipc/**'],
            message: 'Business modules must not import from ipc/ — ipc/ is the dumb registration layer; the data:changed broadcast lives in the notify/ leaf (F4.2b).',
          },
        ],
      }],
    },
  },
  {
    // F4.2d — `ai/`'s own invariant, made explicit and encoded (user
    // decision: amend, do not split — a split is revisited only when the
    // stream code actually needs domain-free reuse). No domain knowledge
    // lives in `ai/`: the owning domain module calls a generic capability
    // here, never the reverse. `ai/` may import `mcp/`, `settings/` and the
    // db-free leaves (`notify/`, `logging/`); it must not import the domain
    // modules or `ipc/` (the `ipc/` side is additionally covered by the
    // F4.2b modules↛ipc rule above). Nothing in `settings/` or `mcp/` may
    // import `ai/` (settings: F4.2c; mcp: module-entry boundary).
    files: ['packages/electron/src/ai/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['warn', {
        patterns: [
          ...ELECTRON_INTERNAL_FILES,
          {
            group: ['**/sessions/**', '**/messages/**', '**/categories/**', '**/classification/**'],
            message: '`ai/` must not import a domain module (sessions/, messages/, categories/, classification/) — no domain knowledge lives in `ai/`; the owning domain module calls a generic capability here, never the reverse. Allowed imports: mcp/, settings/, and the leaves notify/ and logging/ (F4.2d).',
          },
          {
            group: ['**/ipc/**'],
            message: '`ai/` must not import from ipc/ — ipc/ is the dumb registration layer (it registers this module\'s AI_EVENTS, never the other way); the data:changed broadcast lives in the notify/ leaf (F4.2d).',
          },
        ],
      }],
    },
  },
  {
    // Documented `.data` read exceptions (see header; classification/AGENTS.md,
    // mcp/AGENTS.md). Placed AFTER the module blocks — a later block replaces
    // the whole rule for its scope — so each carries the ipc/ pattern too.
    // classification/ reads the owning modules' persistence entry points
    // directly (never their logic entries); mcp.data.ts composes settings.data's
    // two `mcpServers` accessors.
    files: ['packages/electron/src/classification/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['warn', {
        patterns: [
          ...internalFilesExcept(
            '**/categories/categories.data.js',
            '**/sessions/sessions.data.js',
            '**/messages/messages.data.js',
          ),
          NO_IPC_FROM_MODULES,
        ],
      }],
    },
  },
  {
    files: ['packages/electron/src/mcp/mcp.data.ts'],
    rules: {
      'no-restricted-imports': ['warn', {
        patterns: [...internalFilesExcept('**/settings/settings.data.js'), NO_IPC_FROM_MODULES],
      }],
    },
  },
  {
    // main.ts is the composition root: it reads the persisted MCP servers at startup.
    files: ['packages/electron/src/main.ts'],
    rules: {
      'no-restricted-imports': ['warn', { patterns: internalFilesExcept('**/mcp/mcp.data.js') }],
    },
  },
  {
    // Unit tests of a module's persistence layer (and cross-module fixtures)
    // legitimately reach into internal files; only the ipc/ rule stays.
    files: ['packages/electron/src/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
  {
    files: MODULE_FOLDER_TESTS,
    rules: {
      'no-restricted-imports': ['warn', { patterns: [NO_IPC_FROM_MODULES] }],
    },
  },
  {
    files: ['packages/gui/src/components/atoms/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['warn', { patterns: tierForbidden(['molecules', 'organisms', 'layouts', 'pages', 'templates']) }],
    },
  },
  {
    files: ['packages/gui/src/components/molecules/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['warn', { patterns: tierForbidden(['organisms', 'layouts', 'pages', 'templates']) }],
    },
  },
  {
    files: ['packages/gui/src/components/organisms/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['warn', { patterns: tierForbidden(['layouts', 'pages', 'templates']) }],
    },
  },
  {
    files: ['packages/gui/src/components/layouts/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['warn', { patterns: tierForbidden(['pages', 'templates']) }],
    },
  },
  {
    // GUI must not reach into the electron package — the renderer talks to
    // the main process only through `window.electron`. The single accepted
    // cross-package import is the TYPE-ONLY `LRDChatAPI` re-export in
    // packages/gui/src/types/index.ts (`@lrd-chat/electron/preload`, the only
    // path the alias resolves); a value import from it is flagged (F4.4c).
    //
    // NOTE: this rule is the TSC flavour (`@typescript-eslint/no-restricted-imports`)
    // precisely so it does NOT clobber the base `no-restricted-imports` set by
    // the Atomic-tier blocks above — flat-config blocks replace a whole rule
    // for their `files` scope, so a base-rule entry here would silently turn
    // the tier rules off for every GUI file (the bug this comment replaces).
    files: ['packages/gui/src/**/*.{ts,tsx}', 'packages/gui/e2e/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['warn', {
        patterns: [
          {
            group: ['@lrd-chat/electron/**'],
            allowTypeImports: true,
            message: 'GUI code may only `import type` from the electron package (process boundary — use window.electron at runtime). F4.4c.',
          },
          {
            group: ['**/electron/src/**'],
            message: 'GUI code must not import from the electron package via relative paths (process boundary — use window.electron). F4.1.',
          },
        ],
      }],
    },
  },
  {
    files: ['packages/gui/src/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactPlugins,
    },
    rules: {
      ...reactPlugins.configs.recommended.rules,
    },
  },
);