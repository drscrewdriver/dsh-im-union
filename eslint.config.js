/**
 * ESLint flat config (ESLint 10).
 *
 * Baseline, not a style crusade: it catches real defects (unused bindings, useless
 * escapes/assignments, broken regexes) and stays off the two patterns this codebase
 * uses deliberately — `any` in the host-compat shims and `const self = this`.
 * The authoritative type check is `npm run typecheck` (tsc), so no type-aware lint rules.
 */
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: ['lib/**', 'node_modules/**', 'logs/**', 'bdd/**', 'client.js', 'eslint-report.json'],
  },
  {
    files: ['src/**/*.ts'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      'no-unused-vars': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-this-alias': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-useless-assignment': 'warn',
      'no-useless-escape': 'warn',
      'no-control-regex': 'warn',
      'no-regex-spaces': 'warn',
      'no-useless-catch': 'warn',
      'no-regex-spaces': 'warn',
      'preserve-caught-error': 'warn',
      'prefer-const': 'warn',
    },
  },
  {
    files: ['tests/**/*.mjs', 'scripts/**/*.mjs'],
    extends: [js.configs.recommended],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-useless-assignment': 'warn',
      'no-useless-escape': 'warn',
      'no-control-regex': 'warn',
      'no-regex-spaces': 'warn',
      'preserve-caught-error': 'warn',
      'prefer-const': 'warn',
    },
  },
);
