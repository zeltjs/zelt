import { globSync } from 'node:fs';
import { dirname } from 'node:path';
import { defineConfig } from 'vite-plus';

// Validation reads workspace files but only produces diagnostics and temporary files.
const check = (command) => ({
  command,
  cache: { input: [{ auto: true }, '!.tmp/**'], output: [] },
});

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
        ...check([
          'pnpm run lint:built',
          'pnpm test:runtime-contracts',
          'pnpm verify-dist:runtime-contracts',
          'pnpm --filter website verify:docs',
          'pnpm verify-dist',
          'pnpm verify-dist:tree-shaking',
        ]),
        dependsOn: ['cold-cli', 'source-analysis'],
      },
      'source-analysis': check(['pnpm lint:cycle', 'pnpm throw-trace']),
      suite: check(suites),
      'cold-cli': check('pnpm test:cold-cli'),
    },
  },
});
