import { defineConfig, mergeConfig } from 'vitest/config';
import { sharedConfig } from '../vitest.shared.ts';

export default mergeConfig(
  sharedConfig,
  defineConfig({
    test: {
      include: ['.tmp/doc-tests/**/*.test.ts', 'scripts/**/*.test.ts'],
    },
  }),
);
