import { resolve } from 'node:path';

import { getOrCreateProgram } from '@zeltjs/decorator-metadata/inspect';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  assertPortableImportsInNode,
  isAllowedPackageSpecifier,
  mergeAllowedExternalPackages,
} from './portable-import-policy.lib';

const tsconfig = resolve(__dirname, '../../tsconfig.json');

describe('portable-import-policy', () => {
  let ts: typeof import('typescript');

  beforeAll(async () => {
    const result = await getOrCreateProgram(tsconfig);
    if (result.isErr()) throw new Error(result.error.message);
    ts = result.value.ts;
  }, 30_000);

  const checkSource = (
    source: string,
    projectRoot: string,
    allowedPackages?: readonly string[],
  ) => {
    const sf = ts.createSourceFile('__check.ts', source, ts.ScriptTarget.Latest, true);
    return assertPortableImportsInNode(sf, projectRoot, ts, allowedPackages);
  };

  describe('mergeAllowedExternalPackages', () => {
    it('always includes hono and deduplicates user entries', () => {
      expect(mergeAllowedExternalPackages()).toEqual(['hono']);
      expect(mergeAllowedExternalPackages(['valibot', 'hono', '  ', 'valibot'])).toEqual([
        'hono',
        'valibot',
      ]);
    });
  });

  describe('isAllowedPackageSpecifier', () => {
    it('allows hono and its subpaths by default', () => {
      expect(isAllowedPackageSpecifier('hono')).toBe(true);
      expect(isAllowedPackageSpecifier('hono/types')).toBe(true);
      expect(isAllowedPackageSpecifier('hono/utils/types')).toBe(true);
      expect(isAllowedPackageSpecifier('hono/utils/http-status')).toBe(true);
    });

    it('rejects non-hono packages and prefix collisions by default', () => {
      expect(isAllowedPackageSpecifier('@zeltjs/core')).toBe(false);
      expect(isAllowedPackageSpecifier('valibot')).toBe(false);
      expect(isAllowedPackageSpecifier('hono-extra')).toBe(false);
      expect(isAllowedPackageSpecifier('./local')).toBe(false);
    });
  });

  describe('assertPortableImportsInNode', () => {
    const projectRoot = '/repo/pkg';

    it('accepts output importing only hono packages', () => {
      const source = [
        "export type AppType = import('hono').Hono<",
        "  import('hono/types').BlankEnv,",
        "  { '/x': { $get: { output: import('hono/utils/types').JSONValue } } },",
        "  '/'",
        '>;',
      ].join('\n');

      expect(checkSource(source, projectRoot)).toEqual({ ok: true, value: undefined });
    });

    it('ignores string literal types containing import() text', () => {
      const source = [
        "export type AppType = import('hono').Hono<",
        '  {},',
        '  { "/x": { $get: { output: { sample: "import(\'valibot\').Brand" } } } },',
        "  '/'",
        '>;',
      ].join('\n');

      expect(checkSource(source, projectRoot)).toEqual({ ok: true, value: undefined });
    });

    it('detects Windows local project references', () => {
      const result = checkSource(
        'type App = import("C:/repo/pkg/src/user").User;',
        String.raw`C:\\repo\\pkg`,
      );

      expect(result).toEqual({
        ok: false,
        error: { kind: 'local_reference_leaked', reference: 'C:/repo/pkg/src/user' },
      });
    });

    it('detects Windows relative imports', () => {
      const result = checkSource(String.raw`type App = import("..\\user").User;`, projectRoot);

      expect(result).toEqual({
        ok: false,
        error: { kind: 'local_reference_leaked', reference: '../user' },
      });
    });

    it('rejects disallowed external packages like @zeltjs/core and valibot', () => {
      expect(
        checkSource('type Err = import("@zeltjs/core").ValidationErrorBody;', projectRoot),
      ).toEqual({
        ok: false,
        error: { kind: 'external_reference_leaked', reference: '@zeltjs/core' },
      });

      expect(
        checkSource('type Id = string & import("valibot").Brand<"UserId">;', projectRoot),
      ).toEqual({
        ok: false,
        error: { kind: 'external_reference_leaked', reference: 'valibot' },
      });

      expect(
        checkSource(
          'type Id = import("/repo/pkg/node_modules/valibot/dist/index").Brand<"UserId">;',
          projectRoot,
        ),
      ).toEqual({
        ok: false,
        error: {
          kind: 'external_reference_leaked',
          reference: '/repo/pkg/node_modules/valibot/dist/index',
        },
      });
    });

    it('accepts user-allowlisted external packages alongside hono', () => {
      const source = [
        "export type AppType = import('hono').Hono<",
        "  import('hono/types').BlankEnv,",
        "  { '/x': { $post: { input: { json: { id: string & import('valibot').Brand<'UserId'> } } } } },",
        "  '/'",
        '>;',
      ].join('\n');

      expect(checkSource(source, projectRoot, ['hono', 'valibot'])).toEqual({
        ok: true,
        value: undefined,
      });
    });
  });
});
