import js from '@eslint/js'
import globals from 'globals'
import react from 'eslint-plugin-react'
import reactHooks from 'eslint-plugin-react-hooks'

export default [
  {
    ignores: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/coverage/**'],
  },
  {
    files: ['{apps,packages,api,worker}/**/*.{js,jsx,mjs}'],
    ...js.configs.recommended,
  },
  {
    files: ['{apps,packages,api,worker}/**/*.{js,jsx,mjs}'],
    plugins: { react, 'react-hooks': reactHooks },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, ...globals.node, ...globals.serviceworker },
    },
    settings: { react: { version: '18' } },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: {
      ...react.configs.recommended.rules,
      ...react.configs['jsx-runtime'].rules,
      ...reactHooks.configs.recommended.rules,
      // Widespread in the current code: warn or off until a human decides.
      'react/prop-types': 'off',
      'no-control-regex': 'off', // intentional control-character scrubbing
      'no-unused-vars': 'warn',
      'react-hooks/rules-of-hooks': 'warn',
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/immutability': 'warn',
      'react-hooks/purity': 'warn',
    },
  },
  {
    // Vitest runs with globals: true in every app.
    files: ['**/*.test.{js,jsx}', '**/__tests__/**', '**/test/**'],
    languageOptions: {
      globals: Object.fromEntries(
        ['describe', 'it', 'test', 'expect', 'vi', 'beforeEach', 'afterEach', 'beforeAll', 'afterAll'].map((n) => [n, 'readonly']),
      ),
    },
  },
  {
    // Cloudflare Workers runtime globals not in `globals`.
    files: ['worker/**'],
    languageOptions: { globals: { FixedLengthStream: 'readonly' } },
  },
]
