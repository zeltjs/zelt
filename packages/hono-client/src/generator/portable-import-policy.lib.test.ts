import { describe, expect, it } from 'vitest';
import {
  assertPortableImportsOnly,
  isAllowedPackageSpecifier,
  mergeAllowedExternalPackages,
  normalizeExternalImportReferences,
  resolveAllowedModuleSpecifier,
} from './portable-import-policy.lib';

describe('portable-import-policy', () => {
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

  describe('resolveAllowedModuleSpecifier', () => {
    it('maps hono dist type paths to public package specifiers', () => {
      expect(resolveAllowedModuleSpecifier('/repo/node_modules/hono/dist/types/hono.d.ts')).toBe(
        'hono',
      );
      expect(resolveAllowedModuleSpecifier('/repo/node_modules/hono/dist/types/types.d.ts')).toBe(
        'hono/types',
      );
      expect(
        resolveAllowedModuleSpecifier('/repo/node_modules/hono/dist/types/utils/types.d.ts'),
      ).toBe('hono/utils/types');
      expect(
        resolveAllowedModuleSpecifier('/repo/node_modules/hono/dist/types/utils/http-status.d.ts'),
      ).toBe('hono/utils/http-status');
    });

    it('ignores non-allowlisted packages and resolves user-allowlisted packages', () => {
      expect(
        resolveAllowedModuleSpecifier('/repo/node_modules/@zeltjs/core/dist/index.d.ts'),
      ).toBeUndefined();
      expect(
        resolveAllowedModuleSpecifier('/repo/node_modules/valibot/dist/index.d.ts'),
      ).toBeUndefined();

      expect(
        resolveAllowedModuleSpecifier(
          '/repo/node_modules/.pnpm/valibot@1.5.0/node_modules/valibot/dist/index.d.mts',
          ['hono', 'valibot'],
        ),
      ).toBe('valibot');
      expect(
        resolveAllowedModuleSpecifier('/repo/node_modules/@org/shared/dist/index.d.ts', [
          'hono',
          '@org/shared',
        ]),
      ).toBe('@org/shared');
    });
  });

  describe('normalizeExternalImportReferences', () => {
    it('normalizes hono imports including Windows path separators and utils/types', () => {
      expect(
        normalizeExternalImportReferences(
          String.raw`type App = import("C:\\repo\\node_modules\\hono\\dist\\types\\hono").Hono;`,
        ),
      ).toBe("type App = import('hono').Hono;");

      expect(
        normalizeExternalImportReferences(
          'type Value = import("/repo/node_modules/hono/dist/types/utils/types").JSONValue;',
        ),
      ).toBe("type Value = import('hono/utils/types').JSONValue;");
    });

    it('leaves disallowed packages untouched so leak detection catches them', () => {
      const source = 'type Body = import("@zeltjs/core").ValidationErrorBody;';
      expect(normalizeExternalImportReferences(source)).toBe(source);
    });
  });

  describe('assertPortableImportsOnly', () => {
    const projectRoot = '/repo/pkg';

    it('accepts output importing only hono packages', () => {
      const source = [
        "export type AppType = import('hono').Hono<",
        "  import('hono/types').BlankEnv,",
        "  { '/x': { $get: { output: import('hono/utils/types').JSONValue } } },",
        "  '/'",
        '>;',
      ].join('\n');

      expect(assertPortableImportsOnly(source, projectRoot)).toEqual({
        ok: true,
        value: undefined,
      });
    });

    it('detects Windows local project references', () => {
      const result = assertPortableImportsOnly(
        'type App = import("C:/repo/pkg/src/user").User;',
        String.raw`C:\\repo\\pkg`,
      );

      expect(result).toEqual({
        ok: false,
        error: { kind: 'local_reference_leaked', reference: 'C:/repo/pkg/src/user' },
      });
    });

    it('detects Windows relative imports', () => {
      const result = assertPortableImportsOnly(
        String.raw`type App = import("..\\user").User;`,
        projectRoot,
      );

      expect(result).toEqual({
        ok: false,
        error: { kind: 'local_reference_leaked', reference: '../user' },
      });
    });

    it('rejects disallowed external packages like @zeltjs/core and valibot', () => {
      expect(
        assertPortableImportsOnly(
          'type Err = import("@zeltjs/core").ValidationErrorBody;',
          projectRoot,
        ),
      ).toEqual({
        ok: false,
        error: { kind: 'external_reference_leaked', reference: '@zeltjs/core' },
      });

      expect(
        assertPortableImportsOnly(
          'type Id = string & import("valibot").Brand<"UserId">;',
          projectRoot,
        ),
      ).toEqual({
        ok: false,
        error: { kind: 'external_reference_leaked', reference: 'valibot' },
      });

      expect(
        assertPortableImportsOnly(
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

      expect(assertPortableImportsOnly(source, projectRoot, ['hono', 'valibot'])).toEqual({
        ok: true,
        value: undefined,
      });
    });
  });
});
