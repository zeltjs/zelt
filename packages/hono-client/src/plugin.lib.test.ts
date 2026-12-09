import { mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { Controller, createApp, Get, http } from '@zeltjs/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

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

const commands = http({ path: '/commands', controllers: [PluginUserController] });
const unexported = http({ path: '/internal', controllers: [hiddenController()] });
const app = createApp([http({ path: '/api', children: [commands, unexported] })]);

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
    ).rejects.toThrow('not mounted');
  });
});
