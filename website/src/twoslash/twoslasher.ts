import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  CreateTwoslashOptions,
  ExtraFiles,
  TwoslashExecuteOptions,
  TwoslashInstance,
} from 'twoslash';
import { createTwoslasher } from 'twoslash';
import type { TwoslashBlock } from './code-blocks.lib';
import { graphqlDrizzleSetup } from './graphql-drizzle-setup.lib';
import { createTwoslashDiskOptions } from './twoslash-disk.lib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const websiteDir = path.resolve(__dirname, '../..');
const rootDir = path.dirname(websiteDir);
const tsLibDirectory = path.resolve(rootDir, 'node_modules/typescript/lib');

/**
 * Shared Twoslash options used both by the Docusaurus build (to render
 * type-checked code blocks) and by `scripts/typecheck-docs.mts` (to fail CI
 * when a doc snippet stops type-checking). Keeping a single definition prevents
 * the compilerOptions/paths from drifting between rendering and verification.
 */
const twoslashOptions = {
  // Resolve snippet imports from the website’s direct dependencies.
  vfsRoot: websiteDir,
  tsLibDirectory,
  compilerOptions: {
    // module: ESNext + moduleResolution: Bundler — matches how the docs are
    // authored (bare specifiers, `paths` aliases, top-level await). The
    // previous ESNext + NodeNext pairing is rejected by tsc (TS5110), which
    // silently broke type-checking for every block.
    module: 99, // ESNext
    moduleResolution: 100, // Bundler
    target: 99, // ESNext
    lib: ['lib.esnext.full.d.ts'],
    types: ['node'],
    strict: true,
    esModuleInterop: true,
    skipLibCheck: true,
    baseUrl: rootDir,
    paths: {
      '@zeltjs/core/async-context': ['./packages/core/dist/async-context/index.d.ts'],
      '@zeltjs/adapter-tinyjs/renderer': ['./packages/adapter-tinyjs/dist/renderer/index.d.ts'],
      '@zeltjs/adapter-electron': ['./packages/adapter-electron/dist/main/index.d.ts'],
      '@zeltjs/adapter-electron/preload': ['./packages/adapter-electron/dist/preload/index.d.ts'],
      '@zeltjs/adapter-electron/renderer': ['./packages/adapter-electron/dist/renderer/index.d.ts'],
      '@zeltjs/validator-valibot': ['./packages/validator-valibot/dist/index.d.ts'],
      '@zeltjs/validator-valibot/openapi': ['./packages/validator-valibot/dist/openapi/index.d.ts'],
      '@zeltjs/graphql-drizzle/codegen': ['./packages/graphql-drizzle/dist/codegen.d.ts'],
      '@zeltjs/graphql-drizzle/metadata': ['./packages/graphql-drizzle/dist/metadata.d.ts'],
      '@zeltjs/graphql/codegen': ['./packages/graphql/dist/codegen.d.ts'],
      '@zeltjs/kv/adaptor-redis': ['./packages/kv/dist/adaptor-redis/index.d.ts'],
      '@zeltjs/eventbus/adaptor-memory': ['./packages/eventbus/dist/adaptor-memory/index.d.ts'],
      '@zeltjs/eventbus/adaptor-redis': ['./packages/eventbus/dist/adaptor-redis/index.d.ts'],
      '@zeltjs/redis/testing': ['./packages/redis/dist/testing/index.d.ts'],
      '@zeltjs/testing/vitest': ['./packages/testing/dist/adapters/vitest.d.ts'],
      '@zeltjs/testing/jest': ['./packages/testing/dist/adapters/jest.d.ts'],
      '@zeltjs/testing/bun': ['./packages/testing/dist/adapters/bun.d.ts'],
      '@zeltjs/testing/node': ['./packages/testing/dist/adapters/node.d.ts'],
      '@zeltjs/*': ['./packages/*/dist/index.d.ts'],
    },
  },
} satisfies CreateTwoslashOptions;

const databaseService = path.join(__dirname, 'fixtures/graphql-drizzle/drizzle.service.ts');

// Blocks of a guide share files built from that same page, so each language checks its own code.
const sharedFiles = (code: string, page: readonly TwoslashBlock[]): ExtraFiles =>
  code.includes('// @filename: graphql-drizzle/')
    ? graphqlDrizzleSetup(page, readFileSync(databaseService, 'utf8'))
    : {};

/**
 * Twoslash 0.3.9 keeps one virtual file system per instance, even with `cache: false`, and
 * leaves a snippet's files in it when the snippet fails. Each snippet therefore gets its own
 * instance, so no snippet can see another's files and the result does not depend on order.
 */
export const createTwoslasherForPage = () => {
  const optionsForSnippet = {
    ...twoslashOptions,
    ...createTwoslashDiskOptions(),
    cache: false,
  } as const;
  return (page: readonly TwoslashBlock[]): TwoslashInstance =>
    Object.assign(
      (code: string, lang?: string, options?: TwoslashExecuteOptions) =>
        createTwoslasher(optionsForSnippet)(code, lang, {
          ...options,
          extraFiles: { ...sharedFiles(code, page), ...options?.extraFiles },
        }),
      { getCacheMap: () => undefined },
    );
};
