import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const exec = promisify(execFile);

test('the desktop example builds and regenerates its client after a clean workspace install', { timeout: 360_000 }, async () => {
  const temporaryRoot = path.join(root, '.tmp');
  await mkdir(temporaryRoot, { recursive: true });
  const cwd = await mkdtemp(path.join(temporaryRoot, 'cold-cli-'));
  const run = async (args) => {
    await exec('pnpm', args, {
      cwd, timeout: 240_000, maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, TMPDIR: temporaryRoot },
      shell: process.platform === 'win32',
    });
  };
  try {
    const { stdout } = await exec('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root });
    for (const file of stdout.split('\0').filter(Boolean)) {
      const target = path.join(cwd, file);
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(path.join(root, file), target);
    }
    await exec('git', ['init', '--quiet'], { cwd });
    await assert.rejects(access(path.join(cwd, 'packages/cli/dist/cli.js')), { code: 'ENOENT' });
    await assert.rejects(access(path.join(cwd, 'packages/hono-client/dist/cli.js')), { code: 'ENOENT' });
    for (const [directory, command] of [['cli', 'zelt'], ['hono-client', 'zelt-hono']]) {
      const pkg = path.join(cwd, 'packages', directory);
      const manifest = JSON.parse(await readFile(path.join(pkg, 'package.json'), 'utf8'));
      await access(path.join(pkg, manifest.bin[command]));
    }
    await run(['install', '--frozen-lockfile', '--ignore-scripts', '--offline']);
    const generatedPath = path.join(cwd, 'examples/tinyjs-desktop/generated/app-type.ts');
    const backendPath = path.join(cwd, 'examples/tinyjs-desktop/backend/main.js');
    await assert.rejects(access(backendPath), { code: 'ENOENT' });
    await rm(generatedPath);
    await run(['exec', 'vp', 'run', '--no-cache', '-t', '@examples/tinyjs-desktop#build']);
    const built = await readFile(generatedPath, 'utf8');
    await rm(generatedPath);
    await run(['--filter', '@examples/tinyjs-desktop', 'generate:client']);
    assert.equal(await readFile(generatedPath, 'utf8'), built);
    await run(['--filter', '@examples/tinyjs-desktop', 'typecheck']);
    await access(backendPath);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
