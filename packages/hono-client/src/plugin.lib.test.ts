import { mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Controller, createApp, Get, http } from '@zeltjs/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GeneratorService } from './generator';

import { hiddenController } from './generator/test/fixtures/aliased.controller';
import type { HonoClientPluginOptions } from './plugin.lib';
import { honoClientPlugin } from './plugin.lib';

@Controller('/users')
export class PluginUserController {
  @Get('/')
  list() {
    return [{ id: '1' }];
  }
}

// Shares PluginUserController's name but is a different class with different routes.
const legacyUserController = () => {
  @Controller('/users')
  class PluginUserController {
    @Get('/legacy')
    legacy() {
      return [];
    }
  }
  return PluginUserController;
};

const commands = http({ path: '/commands', controllers: [PluginUserController] });
const unexported = http({ path: '/internal', controllers: [hiddenController()] });
const legacy = http({ path: '/legacy', controllers: [legacyUserController()] });
const twin = http({ path: '/twin', controllers: [PluginUserController] });
const app = createApp([http({ path: '/api', children: [commands, unexported, legacy, twin] })]);

describe('honoClientPlugin', () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = join(resolve('.tmp'), `hono-client-plugin-${Date.now()}`);
    await mkdir(cwd, { recursive: true });
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  const runPreBuild = async (options: HonoClientPluginOptions): Promise<string> => {
    await honoClientPlugin(options).preBuild?.({
      cwd,
      build: {},
      loadStaticApp: async () => app,
      registerGeneratedFile: () => undefined,
    });
    return readFile(join(cwd, 'generated', 'app-type.ts'), 'utf-8');
  };

  it('generates every controller in the app by default', async () => {
    await expect(runPreBuild({})).rejects.toThrow('EXPORT_NOT_FOUND');
  });

  it('generates only the controllers of the given module, keeping parent path prefixes', async () => {
    const output = await runPreBuild({ module: commands });

    expect(output).toContain("Route<'GET', '/api/commands/users', typeof PluginUserController");
    expect(output).not.toContain('HiddenController');
  });

  it('excludes controllers of other modules that share a class or a class name', async () => {
    const output = await runPreBuild({ module: commands });

    expect(output).not.toContain('/api/legacy');
    expect(output).not.toContain('.prototype.legacy');
    expect(output).not.toContain('/api/twin');
    expect(output.match(/import type \{ PluginUserController \}/g)).toHaveLength(1);
  });

  it('selects the mounted wrapper independently of its blueprint provider', async () => {
    const delegated = {
      path: commands.path,
      blueprint: commands.blueprint,
      featureClasses: commands.featureClasses,
      runtimeFeatures: commands.runtimeFeatures,
    };
    const root = http({
      path: '/api',
      children: [delegated, http({ path: '/direct', children: [commands] })],
    });
    const service = new GeneratorService();
    const options = { distDir: cwd };
    const { http: published } = createApp([root]);
    const all = await service.generateFromApp(published, options, root);
    expect(all).toContain("Route<'GET', '/api/commands/users'");
    expect(all).toContain("Route<'GET', '/api/direct/commands/users'");
    const wrapped = await service.generateFromApp(published, options, delegated);
    expect(wrapped).toContain("Route<'GET', '/api/commands/users'");
    expect(wrapped).not.toContain('/direct/');
    const direct = await service.generateFromApp(published, options, commands);
    expect(direct).toContain("Route<'GET', '/api/direct/commands/users'");
    expect(direct).not.toContain("'/api/commands/users'");
  });

  it('generates every mount of a module mounted more than once', async () => {
    const remounted = createApp([
      http({ children: [commands, http({ path: '/v2', children: [commands] })] }),
    ]);
    await honoClientPlugin({ module: commands }).preBuild?.({
      cwd,
      build: {},
      loadStaticApp: async () => remounted,
      registerGeneratedFile: () => undefined,
    });
    const output = await readFile(join(cwd, 'generated', 'app-type.ts'), 'utf-8');

    expect(output).toContain("Route<'GET', '/commands/users'");
    expect(output).toContain("Route<'GET', '/v2/commands/users'");
    expect(output.match(/import type \{ PluginUserController \}/g)).toHaveLength(1);
  });

  it('emits an empty route list for a mounted empty module', async () => {
    const empty = http({});
    await honoClientPlugin({ module: empty }).preBuild?.({
      cwd,
      build: {},
      loadStaticApp: async () => createApp([http({ children: [commands, empty] })]),
      registerGeneratedFile: () => undefined,
    });
    const output = await readFile(join(cwd, 'generated', 'app-type.ts'), 'utf8');
    expect(output).toMatch(/BuildAppType<\[\s*\]>/);
  });
  it('rejects a module that is not mounted in the app', async () => {
    const detached = http({ path: '/detached', controllers: [PluginUserController] });
    const other = createApp([http({ controllers: [] })]);

    await expect(
      honoClientPlugin({ module: detached }).preBuild?.({
        cwd,
        build: {},
        loadStaticApp: async () => other,
        registerGeneratedFile: () => undefined,
      }),
    ).rejects.toThrow('module has no controllers mounted');
  });
});

it('reports symbol routes only in selected client modules', async () => {
  const key = Symbol('read');
  @Controller('/items')
  class Items {
    @Get('/') [key]() {
      return { id: 1 };
    }
  }
  const symbols = http({ path: '/admin', controllers: [Items] });
  const root = http({ path: '/api', children: [commands, symbols] });
  const options = { distDir: resolve('.tmp') };
  const service = new GeneratorService();
  await expect(service.generateFromApp(root, options)).rejects.toThrow(
    /GET \/api\/admin\/items.*Items.*Symbol\(read\)/,
  );
  await expect(service.generateFromApp(root, options, commands)).resolves.toContain(
    '/api/commands/users',
  );
});
