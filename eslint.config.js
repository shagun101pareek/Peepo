// ESLint flat config for the whole workspace.
// apps/web adds its own Next.js rules in apps/web/eslint.config.js (step 1.8).
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/** Server code: every log line must go through the redacting pino logger (packages/core). */
const SERVER_CODE = ['apps/api/**/*.ts', 'apps/worker/**/*.ts', 'packages/**/*.ts'];

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/coverage/**',
      'packages/db/src/generated/**',
      'apps/web/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      // Allows `expect(() => fn()).toThrow()`; still flags void values used in other expressions.
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
    },
  },
  {
    files: ['**/test/**/*.ts'],
    rules: {
      // Tests assert on parsed JSON and library internals; non-null assertions keep them readable.
      '@typescript-eslint/no-non-null-assertion': 'off',
      // supertest types response bodies as `any`; tests then assert on their exact shape.
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      // Test doubles are often async to satisfy a Promise-returning signature without awaiting.
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    files: SERVER_CODE,
    rules: { 'no-console': 'error' },
  },
  {
    // @peepo/shared is bundled into the browser: Zod and plain TypeScript only.
    files: ['packages/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['node:*'], message: '@peepo/shared runs in the browser: no Node built-ins.' },
            {
              group: ['@peepo/*'],
              message: '@peepo/shared must not depend on other workspace packages.',
            },
          ],
        },
      ],
    },
  },
  {
    // Build scripts and config files run in Node and may print to the terminal.
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  prettier,
);
