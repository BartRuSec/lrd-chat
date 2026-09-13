import tseslint from 'typescript-eslint';
import reactPlugins from 'eslint-plugin-react-hooks';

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
      '**/e2e/',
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
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-non-null-assertion': 'warn',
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
