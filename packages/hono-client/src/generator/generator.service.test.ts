import { resolve } from 'node:path';

import { Controller, http, StrictErrorHandler } from '@zeltjs/core';
import { describe, expect, it } from 'vitest';

import { GeneratorService } from './generator.service';
import type { HttpMetadata } from './generator.types';
import DefaultController, {
  hiddenController,
  PublicController,
} from './test/fixtures/aliased.controller';

import { PortableValidatedController } from './test/fixtures/portable-validated.controller';

const portableTestTimeout = 30_000;

@Controller('/users')
export class UserController {
  show() {
    return 'show';
  }
  create() {
    return 'create';
  }
}

describe('GeneratorService', () => {
  it.each([
    [PublicController, 'PublicController as InternalController'],
    [DefaultController, 'default as DefaultController'],
  ] as const)('uses verified exports for %s', async (cls, binding) => {
    const output = await new GeneratorService().generateFromMetadata(
      {
        controllers: [
          {
            controller: cls,
            name: cls.name,
            basePath: '/',
            routes: [{ method: 'GET', path: '/', fullPath: '/', methodName: 'show' }],
          },
        ],
      },
      { distDir: '/app/generated' },
    );
    expect(output).toContain(`import type { ${binding} }`);
    expect(output).toContain(`typeof ${cls.name}.prototype.show`);
  });

  it('reports an unexported controller before emitting an invalid import', async () => {
    const cls = hiddenController();
    await expect(
      new GeneratorService().generateFromMetadata(
        {
          controllers: [{ controller: cls, name: cls.name, basePath: '/', routes: [] }],
        },
        { distDir: '/app/generated' },
      ),
    ).rejects.toThrow('EXPORT_NOT_FOUND');
  });

  const metadata: HttpMetadata = {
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

  it('generates AppType from app', async () => {
    const service = new GeneratorService();
    const app = metadata;

    const output = await service.generateFromMetadata(app, { distDir: '/app/generated' });

    expect(output).toContain("import type { Route, BuildAppType } from '@zeltjs/hono-client'");
    expect(output).toContain('import type { UserController }');
    expect(output).toContain('export type AppType = BuildAppType<[');
  });

  it(
    'generates portable AppType from app',
    async () => {
      const service = new GeneratorService();
      const app = metadata;

      const output = await service.generateFromMetadata(app, {
        distDir: resolve(__dirname, '../../generated'),
        portable: true,
        projectRoot: resolve(__dirname, '../..'),
        tsconfig: resolve(__dirname, '../../tsconfig.json'),
      });

      expect(output).toContain("export type AppType = import('hono').Hono<");
      expect(output).not.toContain('import type { UserController }');
      expect(output).not.toContain('BuildAppType');
    },
    portableTestTimeout,
  );

  it('rejects strict generation when metadata routes omit resolved blueprint data', async () => {
    const service = new GeneratorService();
    await expect(
      service.generateFromMetadata(metadata, {
        distDir: resolve(__dirname, '../../generated'),
        tsconfig: resolve(__dirname, '../../tsconfig.json'),
        strict: true,
      }),
    ).rejects.toThrow(/strict mode requires resolved route metadata/);

    await expect(
      service.generateFromMetadata(metadata, {
        distDir: resolve(__dirname, '../../generated'),
        portable: true,
        projectRoot: resolve(__dirname, '../..'),
        tsconfig: resolve(__dirname, '../../tsconfig.json'),
        strict: true,
      }),
    ).rejects.toThrow(/strict mode requires resolved route metadata/);
  });
});

it(
  'generates strict portable request errors without accepting the unrestricted default handler',
  async () => {
    const options = {
      distDir: resolve(__dirname, '../../generated'),
      portable: true,
      projectRoot: resolve(__dirname, '../..'),
      tsconfig: resolve(__dirname, '../../tsconfig.json'),
      strict: true,
    } as const;
    const service = new GeneratorService();
    const controllers = [PortableValidatedController];
    const output = await service.generateFromApp(
      http({ controllers, errorHandlers: [StrictErrorHandler] }),
      options,
    );
    for (const code of [
      'BAD_REQUEST',
      'VALIDATION_FAILED',
      'UNSUPPORTED_MEDIA_TYPE',
      'INTERNAL_ERROR',
    ]) {
      expect(output).toContain(code);
    }
    expect(output).not.toContain('unknownSource');
    await expect(service.generateFromApp(http({ controllers }), options)).rejects.toThrow(
      /Unknown response from errorHandler:DefaultErrorHandler/,
    );
  },
  portableTestTimeout,
);
