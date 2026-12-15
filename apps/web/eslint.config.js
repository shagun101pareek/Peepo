// ESLint for the Next.js app. ESLint 10 with Next.js's own rules and the React Hooks rules,
// wired directly: eslint-config-next 16.5 bundles plugins that do not support ESLint 10 yet
// (see docs/phases/PHASE-1.md, deviations).
import js from '@eslint/js';
import nextPlugin from '@next/eslint-plugin-next';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['.next/**', 'next-env.d.ts'] },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
      globals: globals.browser,
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
      // The browser bundle must never import server code (only @peepo/shared is browser-safe).
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@peepo/core', '@peepo/db', '@peepo/api', '@peepo/worker'],
              message: 'Server-only package: the web app may import @peepo/shared only.',
            },
          ],
        },
      ],
    },
  },
  reactHooks.configs.flat.recommended,
  {
    plugins: { '@next/next': nextPlugin },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
    },
  },
  {
    files: ['test/**/*.ts', 'next.config.ts', 'config/**/*.ts'],
    languageOptions: { globals: globals.node },
  },
  { files: ['**/*.js', '**/*.mjs'], languageOptions: { globals: globals.node } },
  prettier,
);
