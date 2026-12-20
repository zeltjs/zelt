import { ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createRestartHandler } from './dev-server.lib';

it('starts only after a successful generation and retries after a failed restart', async () => {
  const root = resolve(__dirname, '../../../.tmp');
  await mkdir(root, { recursive: true });
  const cwd = await mkdtemp(join(root, 'dev-hooks-'));
  try {
    const state = { childProcess: undefined, isShuttingDown: false };
    const start = vi.fn(() => {
      const child = new ChildProcess();
      Object.defineProperty(child, 'exitCode', { value: 0 });
      return child;
    });
    let invalid = true;
    const restart = createRestartHandler(
      state,
      cwd,
      'entry.ts',
      {
        app: () => ({}),
        plugins: [
          {
            name: 'example',
            preBuild: async () => {
              await writeFile(join(cwd, 'first.ts'), 'export const updated = true;');
              if (invalid) throw new Error('Invalid second endpoint');
              return [];
            },
          },
        ],
      },
      start,
    );
    await restart();
    expect(start).not.toHaveBeenCalled();
    invalid = false;
    await restart();
    expect(start).toHaveBeenCalledTimes(1);
    invalid = true;
    await restart();
    expect(start).toHaveBeenCalledTimes(1);
    invalid = false;
    await restart();
    expect(start).toHaveBeenCalledTimes(2);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
