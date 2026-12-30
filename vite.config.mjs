import { defineConfig } from 'vite-plus';
import lint from './lint.config.mjs';

const workspaceInputs = [
  'packages/**',
  'scripts/**',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.npmrc',
  'tsconfig.json',
  'vite.config.mjs',
  'lint.config.mjs',
  '!**/node_modules/**',
  '!**/.typebuild/**',
  '!**/.artifacts/**',
  '!**/.tmp/**',
];

export default defineConfig({
  lint,
  run: {
    tasks: {
      validation: {
        command: [
          'vp check',
          'pnpm lint:core-layers',
          'pnpm test:runtime-contracts',
          'pnpm verify-dist:runtime-contracts',
          'pnpm --filter website verify:docs',
          'pnpm verify-dist',
          'pnpm verify-dist:tree-shaking',
        ],
        dependsOn: ['cold-cli', 'distribution-cache', 'source-analysis'],
        cache: {
          input: [
            { auto: true },
            '!.tmp/**',
            '!.throw-trace/**',
            '!website/.generated/**',
            '!data/**',
            '!integration/*/.zelt/**',
            '!integration/*/node_modules/**',
          ],
          output: [],
        },
      },
      'source-analysis': {
        command: ['pnpm lint:cycle', 'pnpm throw-trace'],
        // Directory scans see immutable archives that neither analyzer consumes.
        cache: {
          input: [
            { auto: true },
            '!**/.artifacts/**',
            '!**/.typebuild/**',
            '!.throw-trace/**',
            '!.tmp/**',
            '!data/**',
          ],
          output: [],
        },
      },
      suite: {
        command: 'vp test run',
        // The forked test workers create large volumes of temporary file events.
        cache: {
          input: [
            ...workspaceInputs,
            'examples/**',
            'vitest*.ts',
            'integration/ec-backend/tsconfig.json',
          ],
          output: [],
        },
      },
      'distribution-cache': {
        command: 'node --test scripts/distribution-cache.test.mjs',
        cache: {
          input: [
            'scripts/distribution-cache.test.mjs',
            'scripts/pack-distribution.mjs',
            'package.json',
            'pnpm-lock.yaml',
          ],
          output: [],
        },
      },
      'cold-cli': {
        command: 'pnpm test:cold-cli',
        cache: {
          input: [
            ...workspaceInputs,
            'examples/tinyjs-desktop/**',
            'examples/*/package.json',
            'website/package.json',
            '!**/dist/**',
            '!**/*.test.ts',
            '!**/*.test.tsx',
          ],
          output: [],
        },
      },
    },
  },
  fmt: {
    singleQuote: true,
    sortPackageJson: false,
    printWidth: 100,
    ignorePatterns: [
      '**/*.{md,mdx,toml,css,html,yaml,yml,svg,scss}',
      '**/generated/**',
      'website/src/theme/**',
      'packages/studio-ui/test-fixtures/ec-backend.snapshot.json',
      'scripts/**',
      '**/.artifacts/**',
      '**/.typebuild/**',
      '**/dist/**',
      '.tmp/**',
    ],
  },
});
