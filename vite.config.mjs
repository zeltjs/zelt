import { globSync } from 'node:fs';
import { dirname } from 'node:path';
import { defineConfig } from 'vite-plus';
import { workspaceCheckTask } from './scripts/vite-tasks.mjs';

// Each command gets its own automatically tracked cache entry. The workspace
// build has already run, so package test:prepare scripts must not run again.
const suites = globSync(['packages/*/vitest.config.*', 'examples/*/vitest.config.*'], {
  cwd: import.meta.dirname,
})
  .sort()
  .map((file) => `vitest run --root '${dirname(file)}'`);

// Run from the root so every process uses the same file patterns and rule overrides.
const eslint = 'node --max-old-space-size=3072 ./node_modules/eslint/bin/eslint.js';
const lintRoots = ['packages', 'examples'];
const lintTasks = Object.fromEntries(
  globSync(
    lintRoots.map((root) => `${root}/*/`),
    { cwd: import.meta.dirname },
  )
    .sort()
    .map((dir) => [
      `lint-${dir.replace('/', '-')}`,
      workspaceCheckTask(`${eslint} --no-error-on-unmatched-pattern '${dir}'`),
    ]),
);

export default defineConfig({
  run: {
    tasks: {
      ...lintTasks,
      'lint-workspace': {
        ...workspaceCheckTask([
          `${eslint} . ${lintRoots.map((root) => `--ignore-pattern '${root}/*/'`).join(' ')}`,
          'oxlint .',
          'pnpm lint:core-layers',
        ]),
        dependsOn: Object.keys(lintTasks),
      },
      validation: {
        ...workspaceCheckTask([
          'pnpm test:runtime-contracts',
          'pnpm verify-dist:runtime-contracts',
          'pnpm --filter website verify:docs',
          'pnpm verify-dist',
          'pnpm verify-dist:tree-shaking',
        ]),
        dependsOn: ['cold-cli', 'source-analysis', 'lint-workspace'],
      },
      'source-analysis': workspaceCheckTask(['pnpm lint:cycle', 'pnpm throw-trace']),
      suite: workspaceCheckTask(suites),
      'cold-cli': workspaceCheckTask('pnpm test:cold-cli'),
    },
  },
});
