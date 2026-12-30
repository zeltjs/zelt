import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const vp = join(workspace, 'node_modules', 'vite-plus', 'bin', 'vp');
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const success = (result) => {
  assert.equal(result.error, undefined, result.stdout + result.stderr);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return stripVTControlCharacters(result.stdout);
};

test('distribution caches track the actual prerequisite build output', async (t) => {
  const temporary = join(workspace, '.tmp');
  mkdirSync(temporary, { recursive: true });
  const root = mkdtempSync(join(temporary, 'distribution-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  success(spawnSync('git', ['init', '--quiet', '--initial-branch=main'], {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined },
  }));
  const project = join(root, 'packages', 'probe');
  mkdirSync(project, { recursive: true });
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'node_modules'));
  symlinkSync(join(workspace, 'node_modules', 'vite-plus'), join(root, 'node_modules', 'vite-plus'), process.platform === 'win32' ? 'junction' : 'dir');
  copyFileSync(join(workspace, 'scripts/pack-distribution.mjs'), join(root, 'scripts/pack-distribution.mjs'));
  const { packageManager, scripts } = JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8'));
  writeJson(join(root, 'package.json'), {
    name: 'distribution-cache-workspace', private: true, packageManager,
    scripts: { distribution: scripts.distribution },
  });
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n**/dist/\n**/.artifacts/\n');
  writeJson(join(project, 'package.json'), {
    name: '@zeltjs/probe', version: '0.0.0', type: 'module', files: ['dist'],
    scripts: { build: 'node build.mjs', distribution: 'node ../../scripts/pack-distribution.mjs' },
  });
  writeFileSync(join(project, 'build.mjs'), "import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';\nmkdirSync('dist',{recursive:true});\nwriteFileSync('dist/index.js',readFileSync('../../scripts/pure-class-decorators.mjs'));\n");
  const tool = join(root, 'scripts', 'pure-class-decorators.mjs');
  writeFileSync(tool, 'export const marker = "before";\n');
  const run = () => success(spawnSync(process.execPath, [vp, 'run', '--cache', 'distribution'], {
    cwd: root, encoding: 'utf8', timeout: 60000,
    env: { ...process.env, npm_config_offline: 'true' },
  }));
  const archived = () => success(spawnSync('tar', [
    '-xOf', join(project, '.artifacts', 'current.tgz'), 'package/dist/index.js',
  ], { encoding: 'utf8' }));
  run();

  await t.test('unchanged builds reuse the distribution', () => {
    assert.match(run(), /2\/2 cache hit/);
    assert.equal(archived(), readFileSync(join(project, 'dist', 'index.js'), 'utf8'));
  });
  await t.test('changing only a build tool updates the archive', () => {
    writeFileSync(tool, 'export const marker = "after";\n');
    run();
    assert.match(readFileSync(join(project, 'dist', 'index.js'), 'utf8'), /"after"/);
    assert.equal(archived(), readFileSync(join(project, 'dist', 'index.js'), 'utf8'));
  });
  await t.test('restoring missing archives preserves the current build', () => {
    rmSync(join(project, '.artifacts', 'current.tgz'));
    rmSync(join(project, '.artifacts', 'current.json'));
    assert.match(run(), /2\/2 cache hit/);
    assert.equal(archived(), readFileSync(join(project, 'dist', 'index.js'), 'utf8'));
    const archive = readFileSync(join(project, '.artifacts', 'current.tgz'));
    const hash = createHash('sha256').update(archive).digest('hex');
    assert.deepEqual(JSON.parse(readFileSync(join(project, '.artifacts', 'current.json'), 'utf8')), {
      tarball: `${hash}.tgz`,
      directory: `${hash}/package`,
    });
  });
});
