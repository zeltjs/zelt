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

export default defineConfig({
  run: {
    tasks: {
      validation: {
        ...workspaceCheckTask([
          'pnpm run lint:built',
          'pnpm test:runtime-contracts',
          'pnpm verify-dist:runtime-contracts',
          'pnpm --filter website verify:docs',
          'pnpm verify-dist',
          'pnpm verify-dist:tree-shaking',
        ]),
        dependsOn: ['cold-cli', 'source-analysis'],
      },
      'source-analysis': workspaceCheckTask(['pnpm lint:cycle', 'pnpm throw-trace']),
      suite: workspaceCheckTask(suites),
      'cold-cli': workspaceCheckTask('pnpm test:cold-cli'),
    },
  },
});
