import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactPlugin from 'eslint-plugin-react';
import reactHooksPlugin from 'eslint-plugin-react-hooks';
import reactRefreshPlugin from 'eslint-plugin-react-refresh';
import jsxA11yX from 'eslint-plugin-jsx-a11y-x';
import testingLibraryPlugin from 'eslint-plugin-testing-library';
import vitestPlugin from '@vitest/eslint-plugin';
import checkFile from 'eslint-plugin-check-file';

// A pasted token exists in the webview only on one path: `TokenPanel` state, the `onSubmit` of the sign-in screen or
// the replace-token form, the session store, then the command wrapper that sends it to Rust. Sending it to Rust is
// safe, so the rules keep it from leaving any other way: no file on the path stores or logs it, no file anywhere
// makes a network call, and only the two screens on the path can mount `TokenPanel`, which keeps the list true.
const TEST_FILES = ['**/*.test.{ts,tsx}', 'src/test/**'];
const TOKEN_CONSUMER_FILES = ['src/components/sign-in/sign-in-screen.tsx', 'src/components/settings/replace-token-form.tsx'];
const TOKEN_PATH_FILES = ['src/components/sign-in/token-panel.tsx', ...TOKEN_CONSUMER_FILES, 'src/store/session-store.ts', 'src/ipc/commands.ts'];

const NETWORK_GLOBALS = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'].map((name) => ({
  name,
  message: 'The webview makes no network calls. GitHub calls live in Rust.',
}));
const STORAGE_GLOBALS = ['localStorage', 'sessionStorage', 'indexedDB'].map((name) => ({
  name,
  message: 'A token is held only in component state. Keep storage out of the files it passes through.',
}));

export default tseslint.config(
  {
    ignores: ['dist/**', 'coverage/**', 'eslint.config.js', 'src-tauri/**', 'src/ipc/bindings/**', '.claude/worktrees/**', '.playwright-mcp/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{css,json}'],
    plugins: { 'check-file': checkFile },
    processor: 'check-file/eslint-processor-check-file',
    rules: {
      'check-file/filename-naming-convention': ['error', { '**/*.{css,json}': 'KEBAB_CASE' }, { ignoreMiddleExtensions: true }],
      'check-file/folder-naming-convention': ['error', { '**/*/': 'KEBAB_CASE' }],
    },
  },
  {
    files: ['**/*.{js,jsx,ts,tsx}'],
    plugins: { 'check-file': checkFile },
    rules: {
      'check-file/filename-naming-convention': ['error', { '**/*.{js,jsx,ts,tsx}': 'KEBAB_CASE' }, { ignoreMiddleExtensions: true }],
      'check-file/folder-naming-convention': ['error', { '**/*/': 'KEBAB_CASE' }],
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: { console: 'readonly', fetch: 'readonly', URL: 'readonly' },
    },
    rules: {
      curly: ['error', 'all'],
    },
  },
  {
    // Functions passed to `page.evaluate` run in the browser.
    files: ['scripts/readme-screenshots/capture.config.mjs'],
    languageOptions: {
      globals: { localStorage: 'readonly', window: 'readonly' },
    },
  },
  {
    files: ['scripts/browser-stub.js', 'scripts/readme-screenshot-data.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { localStorage: 'readonly', setTimeout: 'readonly', structuredClone: 'readonly', window: 'readonly' },
    },
    rules: {
      curly: ['error', 'all'],
    },
  },
  {
    files: ['public/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { document: 'readonly', localStorage: 'readonly' },
    },
    rules: {
      curly: ['error', 'all'],
    },
  },
  {
    files: ['src/**/*.{js,ts,tsx}'],
    plugins: {
      react: reactPlugin,
      'react-hooks': reactHooksPlugin,
      'react-refresh': reactRefreshPlugin,
    },
    rules: {
      'react/react-in-jsx-scope': 'off',
      // `customComponentNames` also covers a component that passes the prop on to the DOM.
      'react/no-danger': ['error', { customComponentNames: ['*'] }],
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react-refresh/only-export-components': 'warn',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true }],
      curly: ['error', 'all'],
    },
    settings: {
      react: {
        version: '19',
      },
    },
  },
  {
    files: ['src/components/sanitized-html.tsx'],
    rules: {
      'react/no-danger': 'off',
    },
  },
  {
    files: ['src/**/*.{jsx,tsx}'],
    ...jsxA11yX.configs.recommended,
  },
  {
    files: ['src/**/*.{jsx,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXOpeningElement[name.type='JSXIdentifier'][name.name=/^[a-z]/] > JSXAttribute[name.name='disabled']",
          message: 'Use aria-disabled="true" so the control stays focusable, and block activation in the handler.',
        },
      ],
    },
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    ignores: TEST_FILES,
    // `checkGlobalObject` catches `window.fetch` only when `window` and `self` are known globals.
    languageOptions: { globals: { window: 'readonly', self: 'readonly' } },
    rules: {
      'no-restricted-globals': ['error', { globals: NETWORK_GLOBALS, checkGlobalObject: true }],
      'no-restricted-imports': [
        'error',
        {
          paths: [{ name: '@primer/react', importNames: ['Link'], message: 'Use Link from src/components/link.tsx, whose variant sets the color and underline.' }],
          patterns: [
            {
              regex: '(^|/)token-panel$',
              importNames: ['TokenPanel'],
              message: 'A new screen that receives a pasted token joins TOKEN_CONSUMER_FILES in eslint.config.js.',
            },
          ],
        },
      ],
    },
  },
  {
    files: TOKEN_CONSUMER_FILES,
    rules: {
      'no-restricted-imports': 'off',
    },
  },
  {
    files: TOKEN_PATH_FILES,
    rules: {
      'no-restricted-globals': ['error', { globals: [...NETWORK_GLOBALS, ...STORAGE_GLOBALS], checkGlobalObject: true }],
      'no-console': 'error',
    },
  },
  {
    files: ['**/*.test.{ts,tsx}', 'src/test/**/*.{ts,tsx}'],
    plugins: {
      'testing-library': testingLibraryPlugin,
      vitest: vitestPlugin,
    },
    rules: {
      ...testingLibraryPlugin.configs['flat/react'].rules,
      ...vitestPlugin.configs.recommended.rules,
      'vitest/consistent-test-it': [
        'error',
        {
          fn: 'it',
          withinDescribe: 'it',
        },
      ],
      'vitest/valid-title': [
        'error',
        {
          mustMatch: {
            it: ['^should\\b'],
            test: ['^should\\b'],
          },
        },
      ],
    },
  }
);
