import { defineConfig, mergeConfig } from 'vitest/config';
import { sharedConfig } from '../../vitest.shared';

export default mergeConfig(
  sharedConfig,
  defineConfig({
    test: {
      name: '@zeltjs/openapi',
      include: ['src/**/*.test.ts'],
      passWithNoTests: true,
      testTimeout: 30_000,
    },
  }),
);
