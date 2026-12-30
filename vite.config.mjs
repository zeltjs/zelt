import { defineConfig } from 'vite-plus';

// Validation reads workspace files but only produces diagnostics and temporary files.
const check = (command) => ({
  command,
  cache: { input: [{ auto: true }, '!.tmp/**'], output: [] },
});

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
        dependsOn: ['cold-cli', 'source-analysis', 'verify-distribution'],
      },
      'verify-distribution': check('node --test scripts/distribution.test.mjs'),
      'source-analysis': check(['pnpm lint:cycle', 'pnpm throw-trace']),
      suite: check('pnpm run test:built'),
      'cold-cli': check('pnpm test:cold-cli'),
    },
  },
});
