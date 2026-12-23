import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores(['.next/**', 'out/**', 'build/**', 'dist/**', 'next-env.d.ts', 'node_modules/**']),
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'prefer-const': 'error',
    },
  },
  {
    // Process entry points and CLI scripts exist to write to stdout (startup
    // banner, seed progress, smoke-test result); app code keeps the rule.
    files: ['server.ts', 'prisma/seed.ts', 'scripts/**'],
    rules: { 'no-console': 'off' },
  },
  {
    // Tests read untyped JSON out of API responses; typing every envelope would
    // restate the routes' own types for no gain.
    files: ['tests/**'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    // Importing next/server outside the routing layer breaks the custom server:
    // it loads before Next prepares, so Next caches a fake AsyncLocalStorage
    // and every request throws an invariant. Shared libs return a plain
    // Response instead (see src/lib/api/response.ts). `next/headers` is left
    // alone: it is only legal where a request context exists anyway.
    files: ['**/*.{ts,tsx,js,jsx,mjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'next/server',
              message:
                'Only route handlers and middleware may import next/server. Shared libs must return a plain Response (see src/lib/api/response.ts).',
            },
          ],
        },
      ],
    },
  },
  {
    // The routing layer is where next/server belongs.
    files: [
      'src/app/**/route.ts',
      'src/app/**/route.tsx',
      'src/app/**/*.tsx',
      'src/app/**/*.ts',
      'src/middleware.ts',
    ],
    rules: { 'no-restricted-imports': 'off' },
  },
]);

export default eslintConfig;
