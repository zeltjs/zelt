import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const nxDirectory = join(workspace, 'node_modules', 'nx');
const nxManifest = JSON.parse(readFileSync(join(nxDirectory, 'package.json'), 'utf8'));
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const success = (result) => {
  assert.equal(result.error, undefined, result.stdout + result.stderr);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return stripVTControlCharacters(result.stdout);
};

test('every vitest workspace project defines a cached Nx test target', () => {
  const missing = [];
  for (const parent of ['packages', 'examples']) {
    for (const entry of readdirSync(join(workspace, parent)).sort()) {
      const dir = join(workspace, parent, entry);
      if (!existsSync(join(dir, 'vitest.config.ts'))) continue;
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      if (typeof manifest.scripts?.test !== 'string') {
        missing.push(`${parent}/${entry}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('generated verification targets track git index state for their fixtures', () => {
  const manifest = JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8'));
  const targets = manifest.nx?.targets ?? {};
  const expected = [
    ['verify-generated:openapi', 'examples/hello/generated/openapi.json'],
    ['verify-generated:studio-snapshot', 'packages/studio-ui/test-fixtures/ec-backend.snapshot.json'],
  ];
  for (const [targetName, fixturePath] of expected) {
    const target = targets[targetName];
    assert.equal(target?.cache, true, `${targetName} must be cacheable`);
    const hasIndexInput = (target?.inputs ?? []).some(
      (input) =>
        typeof input === 'object' &&
        input !== null &&
        typeof input.runtime === 'string' &&
        input.runtime.includes('git ls-files -s') &&
        input.runtime.includes(fixturePath),
    );
    assert.equal(hasIndexInput, true, `${targetName} must hash git index state of ${fixturePath}`);
  }
});

test('test-only edits preserve downstream build, typecheck, and test caches while production edits invalidate them', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'zelt-precommit-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  success(
    spawnSync('git', ['init', '--quiet', '--initial-branch=main'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined },
    }),
  );

  const producer = join(root, 'packages', 'producer');
  const consumer = join(root, 'packages', 'consumer');
  mkdirSync(join(producer, 'src'), { recursive: true });
  mkdirSync(join(consumer, 'src'), { recursive: true });
  mkdirSync(join(root, 'scripts'));
  symlinkSync(
    join(workspace, 'node_modules'),
    join(root, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );

  for (const file of [
    'nx.json',
    'pnpm-lock.yaml',
    'vitest.config.ts',
    'vitest.shared.ts',
    'scripts/pure-class-decorators.mjs',
    'scripts/typecheck-project.mjs',
    'scripts/vitest.setup.ts',
    'scripts/prepare-vitest.mjs',
  ]) {
    copyFileSync(join(workspace, file), join(root, file));
  }

  writeJson(join(root, 'package.json'), {
    name: 'precommit-cache-workspace',
    private: true,
    packageManager: 'pnpm@10.33.0',
    devDependencies: { nx: nxManifest.version },
  });
  writeJson(join(root, 'tsconfig.json'), {});
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n.nx/\n**/dist/\n**/.typebuild/\n');

  writeJson(join(producer, 'package.json'), {
    name: 'producer',
    version: '0.0.0',
    type: 'module',
    scripts: {
      build: 'node build.mjs',
      typecheck: 'node typecheck.mjs',
      test: 'node test.mjs',
    },
  });
  writeJson(join(consumer, 'package.json'), {
    name: 'consumer',
    version: '0.0.0',
    type: 'module',
    dependencies: { producer: 'workspace:*' },
    scripts: {
      build: 'node build.mjs',
      typecheck: 'node typecheck.mjs',
      test: 'node test.mjs',
    },
  });

  const buildScript =
    "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';\n" +
    "mkdirSync('dist', { recursive: true });\n" +
    "writeFileSync('dist/index.js', readFileSync('src/index.ts', 'utf8'));\n";
  const typecheckScript =
    "import { mkdirSync, writeFileSync } from 'node:fs';\n" +
    "mkdirSync('.typebuild', { recursive: true });\n" +
    "writeFileSync('.typebuild/stamp.txt', 'ok');\n";
  const testScript = "console.log('tests ok');\n";

  for (const dir of [producer, consumer]) {
    writeFileSync(join(dir, 'build.mjs'), buildScript);
    writeFileSync(join(dir, 'typecheck.mjs'), typecheckScript);
    writeFileSync(join(dir, 'test.mjs'), testScript);
  }

  const producerSrc = join(producer, 'src', 'index.ts');
  const producerTest = join(producer, 'src', 'index.test.ts');
  writeFileSync(producerSrc, 'export const v = 1;\n');
  writeFileSync(producerTest, 'export const t = 1;\n');
  writeFileSync(join(consumer, 'src', 'index.ts'), 'export const c = 1;\n');
  writeFileSync(join(consumer, 'src', 'index.test.ts'), 'export const ct = 1;\n');

  const initialTime = new Date();
  utimesSync(producerSrc, initialTime, initialTime);
  utimesSync(producerTest, initialTime, initialTime);

  const runMany = (targets) =>
    success(
      spawnSync(
        process.execPath,
        [join(nxDirectory, nxManifest.bin.nx), 'run-many', '-t', targets, '--outputStyle=static'],
        {
          cwd: root,
          encoding: 'utf8',
          timeout: 60000,
          env: { ...process.env, NX_DAEMON: 'false', NX_ISOLATE_PLUGINS: 'false', CI: 'true' },
        },
      ),
    );

  // Prime caches
  runMany('build,typecheck,test');

  const cached = (target) =>
    new RegExp(`nx run ${target}\\s+\\[(?:local cache|existing outputs match the cache[^\\]]*)\\]`);

  await t.test('editing only producer test keeps producer:build and all consumer targets cached', () => {
    writeFileSync(producerTest, 'export const t = 2;\n');
    const changed = new Date(initialTime.getTime() + 2000);
    utimesSync(producerTest, changed, changed);

    const out = runMany('build,typecheck,test');
    assert.match(out, cached('producer:build'));
    assert.match(out, cached('consumer:build'));
    assert.match(out, cached('consumer:typecheck'));
    assert.match(out, cached('consumer:test'));
    assert.doesNotMatch(out, cached('producer:typecheck'));
    assert.doesNotMatch(out, cached('producer:test'));
  });

  await t.test('editing producer production source invalidates consumer build, typecheck, and test', () => {
    writeFileSync(producerSrc, 'export const v = 2;\n');
    const changed = new Date(initialTime.getTime() + 4000);
    utimesSync(producerSrc, changed, changed);

    const out = runMany('build,typecheck,test');
    assert.doesNotMatch(out, cached('producer:build'));
    assert.doesNotMatch(out, cached('consumer:build'));
    assert.doesNotMatch(out, cached('consumer:typecheck'));
    assert.doesNotMatch(out, cached('consumer:test'));
  });
});
