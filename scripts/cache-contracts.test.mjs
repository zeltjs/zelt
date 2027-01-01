import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  CONSUMER_SANDBOX_EXCLUDES,
  L2_CACHE_EXCLUDES,
  SCRATCH_EXCLUDES,
  WORKSPACE_NON_INPUTS,
} from './vite-tasks.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const readJson = (relPath) => JSON.parse(readFileSync(path.join(root, relPath), 'utf8'));

test('integration/.gitignore entries match L1 consumer sandbox exclusions 1-to-1', () => {
  const ignoreLines = readFileSync(path.join(root, 'integration/.gitignore'), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));

  const expectedExcludes = ignoreLines
    .flatMap((entry) => {
      if (entry.endsWith('/')) {
        const dir = entry.slice(0, -1);
        return [`!integration/${dir}`, `!integration/${dir}/**`];
      }
      return [`!integration/${entry}`];
    })
    .sort();

  assert.deepEqual([...CONSUMER_SANDBOX_EXCLUDES].sort(), expectedExcludes);
});

test('worktree-cache-copy only copies relocatable caches and never leaves unexcluded L2 inputs', () => {
  assert.equal(
    existsSync(path.join(root, 'worktree-cache-copy.config.json')),
    false,
    'Use worktree-cache-copy.config.jsonc as the single config file',
  );
  const rawConfig = readFileSync(path.join(root, 'worktree-cache-copy.config.jsonc'), 'utf8');
  const withoutComments = rawConfig.replace(/^\s*\/\/.*$/gm, '');
  const { caches } = JSON.parse(withoutComments);
  assert.ok(Array.isArray(caches) && caches.length > 0);
  assert.ok(caches.includes('node_modules/.vite/task-cache'));
  assert.ok(caches.includes('.throw-trace/cache.json'));

  // Non-relocatable caches (keyed by absolute worktree paths) or ordering-only hints must stay local.
  const nonRelocatablePatterns = [
    '.vitest-cache',
    'node_modules/.cache/rspack',
    'node_modules/.vite/vitest',
  ];
  for (const cachePath of caches) {
    for (const forbidden of nonRelocatablePatterns) {
      assert.equal(
        cachePath.includes(forbidden),
        false,
        `Non-relocatable cache must not be in worktree-cache-copy.config.json: ${cachePath}`,
      );
    }
  }

  // Every known L2 cache directory must exclude both the directory entry and its contents.
  for (const dir of [
    '**/node_modules/.cache',
    '**/node_modules/.vite',
    '**/node_modules/.vitest-cache',
    '.throw-trace',
    '.codepolicy',
    'website/.docusaurus',
  ]) {
    assert.ok(L2_CACHE_EXCLUDES.includes(`!${dir}`), `Missing L2 dir exclusion: !${dir}`);
    assert.ok(L2_CACHE_EXCLUDES.includes(`!${dir}/**`), `Missing L2 tree exclusion: !${dir}/**`);
  }
  assert.ok(L2_CACHE_EXCLUDES.includes('!packages/*/.typebuild/.tsbuildinfo'));
  assert.deepEqual(SCRATCH_EXCLUDES, ['!**/.tmp', '!**/.tmp/**']);
});

test('every workspace package owns its L1 build and incremental typecheck task contracts in vite.config', async () => {
  const packagesDir = path.join(root, 'packages');
  for (const name of readdirSync(packagesDir).sort()) {
    const pkgDir = path.join(packagesDir, name);
    const manifest = readJson(path.join('packages', name, 'package.json'));
    const tsconfigPath = path.join(pkgDir, 'tsconfig.json');
    const hasIncrementalTypecheck =
      existsSync(tsconfigPath) && readFileSync(tsconfigPath, 'utf8').includes('"tsBuildInfoFile"');

    assert.equal(
      manifest.scripts?.build,
      undefined,
      `packages/${name}/package.json must not duplicate the vite.config build task`,
    );
    if (hasIncrementalTypecheck) {
      assert.equal(
        manifest.scripts?.typecheck,
        undefined,
        `packages/${name}/package.json must not duplicate the vite.config typecheck task`,
      );
    }

    const mjsConfig = path.join(pkgDir, 'vite.config.mjs');
    const tsConfig = path.join(pkgDir, 'vite.config.ts');
    assert.ok(
      existsSync(mjsConfig) || existsSync(tsConfig),
      `packages/${name} must declare its L1 task contract in vite.config`,
    );

    if (existsSync(mjsConfig)) {
      const mod = await import(pathToFileURL(mjsConfig).href);
      const tasks = mod.default?.run?.tasks;
      assert.ok(tasks?.build, `packages/${name}/vite.config.mjs must define run.tasks.build`);
      assert.ok(tasks.build.cache.input.includes('!dist'));
      assert.ok(tasks.build.cache.input.includes('!dist/**'));
      assert.deepEqual(tasks.build.cache.output, ['dist/**']);
      if (hasIncrementalTypecheck) {
        assert.ok(
          tasks?.typecheck,
          `packages/${name}/vite.config.mjs must define run.tasks.typecheck`,
        );
        assert.ok(tasks.typecheck.cache.input.includes('!.typebuild'));
        assert.ok(tasks.typecheck.cache.input.includes('!.typebuild/**'));
        assert.deepEqual(tasks.typecheck.cache.output, ['.typebuild/**']);
      }
    }
  }
});

test('website build task excludes L2 caches and archives only build/** artifacts', async () => {
  const websiteManifest = readJson('website/package.json');
  assert.equal(
    websiteManifest.scripts?.build,
    undefined,
    'website/package.json must not duplicate the vite.config build task',
  );
  const mod = await import(pathToFileURL(path.join(root, 'website/vite.config.mjs')).href);
  const task = mod.default?.run?.tasks?.build;
  assert.ok(task, 'website/vite.config.mjs must define run.tasks.build');
  assert.ok(task.cache.input.includes('!build'));
  assert.ok(task.cache.input.includes('!build/**'));
  assert.deepEqual(task.cache.output, ['build/**']);
  for (const entry of WORKSPACE_NON_INPUTS) {
    assert.ok(
      task.cache.input.some(
        (candidate) =>
          typeof candidate === 'object' &&
          'pattern' in candidate &&
          candidate.pattern === entry.pattern &&
          candidate.base === entry.base,
      ),
      `website build task must include workspace non-input exclusion ${entry.pattern}`,
    );
  }
});
