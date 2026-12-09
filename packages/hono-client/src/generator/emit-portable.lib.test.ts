import { resolve } from 'node:path';

import { Controller } from '@zeltjs/core';
import { getOrCreateProgram } from '@zeltjs/decorator-metadata/inspect';
import { describe, expect, it } from 'vitest';
import type { ControllerClass, HttpMetadata } from './generator.types';
import { PortableAppTypeEmitterService } from './portable-app-type-emitter.service';
import { PortableDtoController } from './test/fixtures/portable-dto.controller';
import { PortableLicenseController } from './test/fixtures/portable-license.controller';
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
      name: 'UserController',
      routes: [{ method: 'GET', path: '/:id', fullPath: '/users/:id', methodName: 'show' }],
    },
    {
      basePath: '/posts',
      name: 'PostController',
      routes: [{ method: 'GET', path: '/', fullPath: '/posts', methodName: 'list' }],
    },
  ],
};

const missingMethodMetadata: HttpMetadata = {
  controllers: [
    {
      basePath: '/users',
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

const expectGeneratedAppTypeToTypeCheck = async (sourceText: string) => {
  const result = await getOrCreateProgram(tsconfig);
  expect(result.isOk()).toBe(true);
  if (result.isErr()) return;

  const { ts, program: baseProgram } = result.value;
  const compilerOptions = baseProgram.getCompilerOptions();
  const fileName = resolve(distDir, 'app-type.ts');
  const sourceFile = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true);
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
    if (requestedFileName === fileName) return sourceText;
    return readFile(requestedFileName);
  };

  const generatedProgram = ts.createProgram({
    rootNames: [fileName],
    options: compilerOptions,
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
        controllers: [UserController] as readonly ControllerClass[],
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
        controllers: [UserController] as readonly ControllerClass[],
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
        controllers: [UserController] as readonly ControllerClass[],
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
        controllers: [UserController] as readonly ControllerClass[],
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
        controllers: [UserController, PostController] as readonly ControllerClass[],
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
        controllers: [UserController] as readonly ControllerClass[],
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
        controllers: [PortableDtoController] as readonly ControllerClass[],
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
        controllers: [PortableLicenseController] as readonly ControllerClass[],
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
        controllers: [UserController] as readonly ControllerClass[],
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
        controllers: [UserController] as readonly ControllerClass[],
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
            name: 'PortableReplyController',
            routes: [
              { method: 'GET', path: '/:id', fullPath: '/portable-reply/:id', methodName: 'show' },
            ],
          },
        ],
      };
      const result = await emitter.emit({
        metadata,
        controllers: [PortableReplyController],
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
            name: 'PortableValidatedController',
            routes: [
              { method: 'POST', path: '/', fullPath: '/portable-validated', methodName: 'create' },
            ],
          },
        ],
      };
      const result = await emitter.emit({
        metadata,
        controllers: [PortableValidatedController],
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
});
