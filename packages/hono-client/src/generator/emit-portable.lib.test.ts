import { resolve } from 'node:path';
import { Controller, http } from '@zeltjs/core';
import { getOrCreateProgram } from '@zeltjs/decorator-metadata/inspect';
import { describe, expect, it } from 'vitest';
import { GeneratorService } from './generator.service';
import type { HttpMetadata } from './generator.types';
import { PortableAppTypeEmitterService } from './portable-app-type-emitter.service';
import {
  ContractController,
  RequireSession,
  Unavailable,
} from './test/fixtures/contract.controller';
import { PortableDtoController } from './test/fixtures/portable-dto.controller';
import { PortableExternalTypesController } from './test/fixtures/portable-external-types.controller';
import { PortableLicenseController } from './test/fixtures/portable-license.controller';
import { PortableRecursiveController } from './test/fixtures/portable-recursive.controller';
import { PortableReplyController } from './test/fixtures/portable-reply.controller';
import { PortableValidatedController } from './test/fixtures/portable-validated.controller';

@Controller('/users')
export class UserController {
  show(): { id: string; name: string } {
    return { id: '1', name: 'test' };
  }

  create(): { id: string; name: string } {
    return { id: '2', name: 'created' };
  }
}

@Controller('/posts')
export class PostController {
  list(): { title: string }[] {
    return [{ title: 'hello' }];
  }
}

const singleControllerMetadata: HttpMetadata = {
  controllers: [
    {
      basePath: '/users',
      controller: UserController,
      name: 'UserController',
      routes: [
        { method: 'GET', path: '/:id', fullPath: '/users/:id', methodName: 'show' },
        { method: 'POST', path: '/', fullPath: '/users', methodName: 'create' },
      ],
    },
  ],
};

const multiControllerMetadata: HttpMetadata = {
  controllers: [
    {
      basePath: '/users',
      controller: UserController,
      name: 'UserController',
      routes: [{ method: 'GET', path: '/:id', fullPath: '/users/:id', methodName: 'show' }],
    },
    {
      basePath: '/posts',
      controller: PostController,
      name: 'PostController',
      routes: [{ method: 'GET', path: '/', fullPath: '/posts', methodName: 'list' }],
    },
  ],
};

const missingMethodMetadata: HttpMetadata = {
  controllers: [
    {
      basePath: '/users',
      controller: UserController,
      name: 'UserController',
      routes: [
        { method: 'GET', path: '/missing', fullPath: '/users/missing', methodName: 'missing' },
      ],
    },
  ],
};

const distDir = resolve(__dirname, '../../generated');
const tsconfig = resolve(__dirname, '../../tsconfig.json');
const projectRoot = resolve(__dirname, '../..');
const portableTestTimeout = 30_000;

const portableDtoMetadata: HttpMetadata = {
  controllers: [
    {
      basePath: '/portable-dto',
      controller: PortableDtoController,
      name: 'PortableDtoController',
      routes: [
        {
          method: 'GET',
          path: '/:id',
          fullPath: '/portable-dto/:id',
          methodName: 'show',
        },
      ],
    },
  ],
};

const portableLicenseMetadata: HttpMetadata = {
  controllers: [
    {
      basePath: '/license',
      controller: PortableLicenseController,
      name: 'PortableLicenseController',
      routes: [
        {
          method: 'GET',
          path: '/validate',
          fullPath: '/license/validate',
          methodName: 'validate',
        },
      ],
    },
  ],
};

const expectGeneratedAppTypeToTypeCheck = async (sourceText: string, extraConsumerSource = '') => {
  const result = await getOrCreateProgram(tsconfig);
  expect(result.isOk()).toBe(true);
  if (result.isErr()) return;

  const { ts, program: baseProgram } = result.value;
  const compilerOptions = baseProgram.getCompilerOptions();
  const fileName = resolve(distDir, 'app-type.ts');
  const fullSource = extraConsumerSource ? `${sourceText}\n${extraConsumerSource}\n` : sourceText;
  const sourceFile = ts.createSourceFile(fileName, fullSource, ts.ScriptTarget.Latest, true);
  const host = ts.createCompilerHost(compilerOptions);
  const getSourceFile = host.getSourceFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const readFile = host.readFile.bind(host);

  host.getSourceFile = (requestedFileName, languageVersion, onError, shouldCreateNewSourceFile) => {
    if (requestedFileName === fileName) return sourceFile;
    return getSourceFile(requestedFileName, languageVersion, onError, shouldCreateNewSourceFile);
  };
  host.fileExists = (requestedFileName) =>
    requestedFileName === fileName || fileExists(requestedFileName);
  host.readFile = (requestedFileName) => {
    if (requestedFileName === fileName) return fullSource;
    return readFile(requestedFileName);
  };

  const generatedProgram = ts.createProgram({
    rootNames: [fileName],
    options: { ...compilerOptions, composite: false },
    host,
  });
  const diagnostics = [
    ...generatedProgram.getSyntacticDiagnostics(),
    ...generatedProgram.getSemanticDiagnostics(),
  ];
  expect(diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([]);
};

describe('emitPortableAppType', () => {
  const emitter = new PortableAppTypeEmitterService();

  it(
    'generates portable output for GET endpoint',
    async () => {
      const result = await emitter.emit({
        metadata: singleControllerMetadata,
        distDir,
        tsconfig,
        projectRoot,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.value).toContain('$get');
      expect(result.value).toContain('/users/:id');
      expect(result.value).toContain('id: string');
      expect(result.value).toContain('name: string');
    },
    portableTestTimeout,
  );

  it(
    'generates portable output for POST endpoint',
    async () => {
      const result = await emitter.emit({
        metadata: singleControllerMetadata,
        distDir,
        tsconfig,
        projectRoot,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.value).toContain('$post');
      expect(result.value).toContain('/users');
    },
    portableTestTimeout,
  );

  it(
    'does not contain controller imports',
    async () => {
      const result = await emitter.emit({
        metadata: singleControllerMetadata,
        distDir,
        tsconfig,
        projectRoot,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.value).not.toContain('UserController');
      expect(result.value).not.toContain('import type { UserController');
    },
    portableTestTimeout,
  );

  it(
    'uses import() syntax for external hono types',
    async () => {
      const result = await emitter.emit({
        metadata: singleControllerMetadata,
        distDir,
        tsconfig,
        projectRoot,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.value).toContain("import('hono').Hono");
      expect(result.value).not.toContain(projectRoot);
    },
    portableTestTimeout,
  );

  it(
    'handles multiple controllers',
    async () => {
      const result = await emitter.emit({
        metadata: multiControllerMetadata,
        distDir,
        tsconfig,
        projectRoot,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.value).toContain('/users/:id');
      expect(result.value).toContain('/posts');
      expect(result.value).toContain('$get');
      expect(result.value).toContain('title: string');
    },
    portableTestTimeout,
  );

  it(
    'returns error when emitted AppType has semantic diagnostics',
    async () => {
      const result = await emitter.emit({
        metadata: missingMethodMetadata,
        distDir,
        tsconfig,
        projectRoot,
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;

      expect(result.error.kind).toBe('type_resolution_failed');
      if (result.error.kind !== 'type_resolution_failed') return;
      expect(result.error.message).toContain('missing');
    },
    portableTestTimeout,
  );

  it(
    'generates type-checkable portable output for generic DTOs with imported local DTOs',
    async () => {
      const result = await emitter.emit({
        metadata: portableDtoMetadata,
        distDir,
        tsconfig,
        projectRoot,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.value).toContain('/portable-dto/:id');
      expect(result.value).toContain('value:');
      expect(result.value).toContain('bio: string');
      expect(result.value).not.toContain('PortableProfile');
      await expectGeneratedAppTypeToTypeCheck(result.value);
    },
    portableTestTimeout,
  );

  it(
    'preserves string literal types when inlining imported local aliases',
    async () => {
      const result = await emitter.emit({
        metadata: portableLicenseMetadata,
        distDir,
        tsconfig,
        projectRoot,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.value).toMatch(/status:\s*['"]valid['"]/);
      expect(result.value).toMatch(/status:\s*['"]revoked['"]/);
      expect(result.value).not.toContain('cense-se');
      expect(result.value).not.toContain('orResponse');
      await expectGeneratedAppTypeToTypeCheck(result.value);
    },
    portableTestTimeout,
  );

  it(
    'includes generated file header',
    async () => {
      const result = await emitter.emit({
        metadata: singleControllerMetadata,
        distDir,
        tsconfig,
        projectRoot,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.value).toContain('THIS FILE IS GENERATED');
      expect(result.value).toContain('export type AppType =');
    },
    portableTestTimeout,
  );

  it(
    'returns error for invalid tsconfig',
    async () => {
      const result = await emitter.emit({
        metadata: singleControllerMetadata,
        distDir,
        tsconfig: '/nonexistent/tsconfig.json',
        projectRoot,
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;

      expect(result.error.kind).toBe('tsconfig_error');
    },
    portableTestTimeout,
  );

  it(
    'emits portable status/body pairs for implicit JSON and reply data',
    async () => {
      const metadata: HttpMetadata = {
        controllers: [
          {
            basePath: '/portable-reply',
            controller: PortableReplyController,
            name: 'PortableReplyController',
            routes: [
              { method: 'GET', path: '/:id', fullPath: '/portable-reply/:id', methodName: 'show' },
            ],
          },
        ],
      };
      const result = await emitter.emit({
        metadata,
        distDir,
        tsconfig,
        projectRoot,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error.kind);
      expect(result.value).toContain('status: 200');
      expect(result.value).toContain('status: 404');
      expect(result.value).toContain('status: 500');
      expect(result.value).not.toContain('HTTP_REPLY_BRAND');
      expect(result.value).not.toContain('headerOperations');
      await expectGeneratedAppTypeToTypeCheck(result.value);
    },
    portableTestTimeout,
  );

  it(
    'emits the validation error body without importing zelt packages',
    async () => {
      const metadata: HttpMetadata = {
        controllers: [
          {
            basePath: '/portable-validated',
            controller: PortableValidatedController,
            name: 'PortableValidatedController',
            routes: [
              { method: 'POST', path: '/', fullPath: '/portable-validated', methodName: 'create' },
            ],
          },
        ],
      };
      const result = await emitter.emit({
        metadata,
        distDir,
        tsconfig,
        projectRoot,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error.kind);
      expect(result.value).toContain('status: 400');
      expect(result.value).toContain('VALIDATION_FAILED');
      expect(result.value).not.toContain('@zeltjs/');
      await expectGeneratedAppTypeToTypeCheck(result.value);
    },
    portableTestTimeout,
  );

  it(
    'expands direct @zeltjs/core error types and strips symbol-only brands from request/response types',
    async () => {
      const metadata: HttpMetadata = {
        controllers: [
          {
            basePath: '/portable-external',
            controller: PortableExternalTypesController,
            name: 'PortableExternalTypesController',
            routes: [
              {
                method: 'POST',
                path: '/orders',
                fullPath: '/portable-external/orders',
                methodName: 'create',
              },
              {
                method: 'POST',
                path: '/report',
                fullPath: '/portable-external/report',
                methodName: 'report',
              },
              {
                method: 'GET',
                path: '/errors',
                fullPath: '/portable-external/errors',
                methodName: 'errorSample',
              },
            ],
          },
        ],
      };
      const result = await emitter.emit({
        metadata,
        distDir,
        tsconfig,
        projectRoot,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error.kind);

      expect(result.value).toContain('/portable-external/orders');
      expect(result.value).toContain('userId: string');
      expect(result.value).toContain('count?: number');
      expect(result.value).toContain('INTERNAL_ERROR');
      expect(result.value).toContain('VALIDATION_FAILED');
      expect(result.value).not.toContain('@zeltjs/');
      expect(result.value).not.toContain('ExternalBrand');
      expect(result.value).not.toContain('ExternalFlavor');
      expect(result.value).not.toContain('BrandSymbol');
      expect(result.value).not.toContain('FlavorSymbol');

      const imports = [...result.value.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)].map(
        (m) => m[1],
      );
      expect(imports.length).toBeGreaterThan(0);
      expect(imports.every((spec) => spec === 'hono' || spec?.startsWith('hono/'))).toBe(true);
      await expectGeneratedAppTypeToTypeCheck(
        result.value,
        [
          "import { hc } from 'hono/client';",
          '',
          'const client = hc<AppType>("http://localhost");',
          'export const callOrders = async () => {',
          '  const res = await client["portable-external"].orders.$post({',
          '    json: { userId: "u1", role: "admin", tags: ["a"], meta: { k: "v" } },',
          '  });',
          '  if (res.status === 201) {',
          '    const ok: { id: string; role: "admin" | "member"; count: number } = await res.json();',
          '    return ok;',
          '  }',
          '  if (res.status === 400 || res.status === 415) {',
          '    const invalid: { code: "VALIDATION_FAILED" | "BAD_REQUEST" | "UNSUPPORTED_MEDIA_TYPE" } = await res.json();',
          '    return invalid;',
          '  }',
          '  const err: { code: "INTERNAL_ERROR"; message: string } = await res.json();',
          '  return err;',
          '};',
        ].join('\n'),
      );
    },
    portableTestTimeout,
  );

  it(
    'returns type_resolution_failed for recursive types',
    async () => {
      const metadata: HttpMetadata = {
        controllers: [
          {
            basePath: '/portable-recursive',
            controller: PortableRecursiveController,
            name: 'PortableRecursiveController',
            routes: [
              { method: 'GET', path: '/', fullPath: '/portable-recursive', methodName: 'tree' },
            ],
          },
        ],
      };
      const result = await emitter.emit({
        metadata,
        distDir,
        tsconfig,
        projectRoot,
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.kind).toBe('type_resolution_failed');
      if (result.error.kind !== 'type_resolution_failed') return;
      expect(result.error.message).toContain('Recursive type reference is not supported');
    },
    portableTestTimeout,
  );

  it(
    'preserves imports for packages explicitly listed in allowExternalImports',
    async () => {
      const metadata: HttpMetadata = {
        controllers: [
          {
            basePath: '/portable-external',
            controller: PortableExternalTypesController,
            name: 'PortableExternalTypesController',
            routes: [
              {
                method: 'POST',
                path: '/report',
                fullPath: '/portable-external/report',
                methodName: 'report',
              },
            ],
          },
        ],
      };
      const result = await emitter.emit({
        metadata,
        distDir,
        tsconfig,
        projectRoot,
        allowExternalImports: ['@zeltjs/core'],
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error.kind);

      expect(result.value).toContain("import('@zeltjs/core').InternalErrorBody");
      await expectGeneratedAppTypeToTypeCheck(result.value);
    },
    portableTestTimeout,
  );
});

it.each([false, true])(
  'checks actual route contracts with portable=%s',
  async (portable) => {
    const app = http({
      controllers: [ContractController],
      middlewares: [RequireSession],
      errorHandlers: [Unavailable],
    }).blueprint();
    const output = await new GeneratorService().generateFromApp(
      app,
      portable ? { distDir, tsconfig, projectRoot, portable: true } : { distDir },
    );
    await expectGeneratedAppTypeToTypeCheck(
      output,
      `
 import {hc} from 'hono/client';
 import type {UnknownResponses} from '@zeltjs/hono-client';
 type Expected={path:'/contract/opaque';method:'$get';source:'RawMiddleware.use'};
 export const checkSource=(origin:UnknownResponses<AppType>):Expected=>origin;
 export const checkPresence=(origin:Expected):UnknownResponses<AppType>=>origin;
 const client = hc<AppType>('http://localhost');
 export async function check(){
   const raw=await client.contract.opaque.$get();
   if(raw.status===401){
     // @ts-expect-error The raw response may have the same status.
     const unsafe:'LOGIN'=(await raw.json()).code;
     return unsafe;
   }
   const res = await client.contract.private.$get();
   if(res.status===401){
     const code:'LOGIN'=(await res.json()).code;
     return code;
   }
   const other = await client.contract.public.$get();
   const status:200|500|503=other.status;
   if(other.status===503){
     const code:'UNAVAILABLE'=(await other.json()).code;
     return code;
   }
   return status;
 }`,
    );
  },
  portableTestTimeout,
);
