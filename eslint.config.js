import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['dist/', 'node_modules/', 'reports/', 'public/'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    rules: {
      'no-undef': 'error',
      // Rest-destructuring to drop keys and `_` loop counters are intentional.
      'no-unused-vars': ['error', { ignoreRestSiblings: true, varsIgnorePattern: '^_' }],
      // Best-effort storage writes use `try { ... } catch {}` on purpose.
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  { files: ['src/**/*.js'], languageOptions: { globals: { ...globals.browser } } },
  {
    files: ['src/service-worker.js'],
    languageOptions: {
      // Placeholders replaced by tools/buildPwa.mjs after the Vite build.
      globals: { ...globals.serviceworker, __PWA_VERSION__: 'readonly', __PWA_SHELL__: 'readonly' },
    },
  },
  { files: ['tests/**/*.{js,mjs}', 'tools/**/*.{js,mjs}', '*.config.js'], languageOptions: { globals: { ...globals.node } } },
];
