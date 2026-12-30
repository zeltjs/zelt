import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const temporaryRoot = join(workspace, '.tmp');
const nxDirectory = join(workspace, 'node_modules', 'nx');
const nxManifest = JSON.parse(readFileSync(join(nxDirectory, 'package.json'), 'utf8'));
const nxBin = join(nxDirectory, nxManifest.bin.nx);

const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');

const cleanEnv = (extra = {}) => {
  const env = { ...process.env, ...extra };
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'NX_SKIP_NX_CACHE',
    'NX_DISABLE_NX_CACHE',
  ]) {
    delete env[key];
  }
  return env;
};

const runNx = (cwd, args, { isolatedGit = false } = {}) =>
  spawnSync(process.execPath, [nxBin, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60000,
    env: isolatedGit
      ? cleanEnv({ NX_DAEMON: 'false', NX_ISOLATE_PLUGINS: 'false', CI: 'true' })
      : { ...process.env, NX_DAEMON: 'false', NX_ISOLATE_PLUGINS: 'false', CI: 'true' },
  });

const success = (result) => {
  assert.equal(result.error, undefined, result.stdout + result.stderr);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return stripVTControlCharacters(result.stdout);
};

const createTempWorkspace = (t, prefix) => {
  mkdirSync(temporaryRoot, { recursive: true });
  const root = mkdtempSync(join(temporaryRoot, prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};

const gitEnv = cleanEnv({
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
});

const initGit = (cwd) =>
  success(
    spawnSync('git', ['init', '--quiet', '--initial-branch=main'], {
      cwd,
      encoding: 'utf8',
      env: gitEnv,
    }),
  );

test('precommit runs uncached Vitest coverage check before Nx test execution', () => {
  const manifest = JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8'));
  const precommit = manifest.scripts?.precommit ?? '';
  const coverageIndex = precommit.indexOf('pnpm run verify:test-coverage');
  const nxTestIndex = precommit.search(/pnpm nx run-many -t test(?:\s|$)/);
  assert.ok(coverageIndex >= 0, 'precommit must invoke pnpm run verify:test-coverage');
  assert.ok(nxTestIndex > coverageIndex, 'verify:test-coverage must run before nx test');
  assert.equal(
    manifest.nx?.targets?.['verify:test-coverage'],
    undefined,
    'verify:test-coverage must stay uncached outside Nx',
  );
});

test('generated verification targets declare sound caching boundaries', () => {
  const manifest = JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8'));
  const targets = manifest.nx?.targets ?? {};

  const openapi = targets['verify-generated:openapi'];
  assert.equal(openapi?.cache, true, 'verify-generated:openapi must be cacheable');
  assert.ok(
    (openapi?.outputs ?? []).includes('{workspaceRoot}/examples/hello/generated/openapi.json'),
    'verify-generated:openapi must declare its generated file as an output',
  );
  const hasOpenapiIndexInput = (openapi?.inputs ?? []).some(
    (input) =>
      typeof input === 'object' &&
      input !== null &&
      typeof input.runtime === 'string' &&
      input.runtime.includes('git ls-files -s') &&
      input.runtime.includes('examples/hello/generated/openapi.json'),
  );
  assert.equal(hasOpenapiIndexInput, true, 'verify-generated:openapi must hash git index state');

  // Studio snapshot depends on an untracked integration lockfile (.zelt/locks/dist.yaml),
  // so it must not replay cached passes.
  const studio = targets['verify-generated:studio-snapshot'];
  assert.equal(studio?.cache, false, 'verify-generated:studio-snapshot must remain uncached');
});

test('cached generated verification restores unstaged edits and fails on stale staged fixtures', async (t) => {
  const root = createTempWorkspace(t, 'precommit-generated-cache-');
  initGit(root);
  symlinkSync(
    join(workspace, 'node_modules'),
    join(root, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  copyFileSync(join(workspace, 'nx.json'), join(root, 'nx.json'));
  copyFileSync(join(workspace, 'pnpm-lock.yaml'), join(root, 'pnpm-lock.yaml'));
  writeJson(join(root, 'tsconfig.json'), {});
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages: []\n');
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n.nx/\n');
  writeFileSync(
    join(root, 'verify.mjs'),
    "import { writeFileSync } from 'node:fs';\n" +
      "import { spawnSync } from 'node:child_process';\n" +
      "writeFileSync('generated.txt', 'expected\\n');\n" +
      "const r = spawnSync('git', ['diff', '--exit-code', '--', 'generated.txt'], { stdio: 'inherit' });\n" +
      'process.exit(r.status ?? 1);\n',
  );
  writeJson(join(root, 'package.json'), {
    name: 'generated-cache-probe',
    private: true,
    packageManager: 'pnpm@10.33.0',
    devDependencies: { nx: nxManifest.version },
    nx: {
      includedScripts: [],
      targets: {
        'verify-generated': {
          executor: 'nx:run-commands',
          options: { command: 'node verify.mjs' },
          cache: true,
          outputs: ['{workspaceRoot}/generated.txt'],
          inputs: [
            'sharedGlobals',
            '{workspaceRoot}/verify.mjs',
            { runtime: 'git ls-files -s generated.txt' },
          ],
        },
      },
    },
  });

  const fixture = join(root, 'generated.txt');
  writeFileSync(fixture, 'expected\n');
  success(spawnSync('git', ['add', 'generated.txt'], { cwd: root, encoding: 'utf8', env: gitEnv }));

  const cached =
    /nx run generated-cache-probe:verify-generated\s+\[(?:local cache|existing outputs match the cache[^\]]*)\]/;
  const verify = () =>
    runNx(root, ['run', 'generated-cache-probe:verify-generated', '--outputStyle=static'], {
      isolatedGit: true,
    });

  await t.test('unstaged edits do not survive a cached hit', () => {
    writeFileSync(fixture, 'unstaged-drift\n');
    success(verify());
    assert.equal(readFileSync(fixture, 'utf8'), 'expected\n');

    writeFileSync(fixture, 'unstaged-drift\n');
    const out = success(verify());
    assert.match(out, cached);
    assert.equal(readFileSync(fixture, 'utf8'), 'expected\n');
  });

  await t.test('staging a stale fixture invalidates cache and fails verification', () => {
    writeFileSync(fixture, 'stale-staged\n');
    success(spawnSync('git', ['add', 'generated.txt'], { cwd: root, encoding: 'utf8', env: gitEnv }));
    const res = verify();
    assert.equal(res.error, undefined);
    assert.equal(res.status, 1);
    const output = stripVTControlCharacters(res.stdout + res.stderr);
    assert.match(output, /-stale-staged/);
    assert.match(output, /\+expected/);
  });
});

test('test-only edits preserve downstream build, typecheck, and test caches while production edits invalidate them', async (t) => {
  const root = createTempWorkspace(t, 'precommit-cache-');
  initGit(root);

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
    success(runNx(root, ['run-many', '-t', targets, '--outputStyle=static'], { isolatedGit: true }));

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

test('workspaceInstall concept invalidates caches on .npmrc and any workspace manifest changes', async (t) => {
  const rootManifest = JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8'));
  const runtimeInputs = rootManifest.nx?.targets?.['test:runtime-contracts']?.inputs ?? [];
  assert.ok(
    runtimeInputs.includes('workspaceInstall'),
    'test:runtime-contracts must depend on the workspaceInstall concept',
  );
  assert.ok(
    runtimeInputs.includes('vitest'),
    'test:runtime-contracts must depend on the vitest concept',
  );

  const root = createTempWorkspace(t, 'precommit-install-concept-');
  initGit(root);
  symlinkSync(
    join(workspace, 'node_modules'),
    join(root, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  copyFileSync(join(workspace, 'nx.json'), join(root, 'nx.json'));
  copyFileSync(join(workspace, 'pnpm-lock.yaml'), join(root, 'pnpm-lock.yaml'));
  writeJson(join(root, 'tsconfig.json'), {});
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - website\n');
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n.nx/\n');
  const npmrc = join(root, '.npmrc');
  writeFileSync(npmrc, 'auto-install-peers=true\n');

  const websiteDir = join(root, 'website');
  mkdirSync(websiteDir, { recursive: true });
  const websiteManifest = join(websiteDir, 'package.json');
  writeJson(websiteManifest, { name: 'website', version: '0.0.0', dependencies: { a: '1.0.0' } });

  writeJson(join(root, 'package.json'), {
    name: 'install-concept-probe',
    private: true,
    packageManager: 'pnpm@10.33.0',
    devDependencies: { nx: nxManifest.version },
    nx: {
      includedScripts: [],
      targets: {
        check: {
          executor: 'nx:run-commands',
          options: { command: "node -e \"console.log('checked')\"" },
          cache: true,
          outputs: [],
          inputs: ['workspaceInstall'],
        },
      },
    },
  });

  const initialTime = new Date();
  utimesSync(npmrc, initialTime, initialTime);
  utimesSync(websiteManifest, initialTime, initialTime);

  const cached =
    /nx run install-concept-probe:check\s+\[(?:local cache|existing outputs match the cache[^\]]*)\]/;
  const runCheck = () =>
    success(
      runNx(root, ['run', 'install-concept-probe:check', '--outputStyle=static'], {
        isolatedGit: true,
      }),
    );

  runCheck();
  assert.match(runCheck(), cached);

  await t.test('editing .npmrc invalidates workspaceInstall cache', () => {
    writeFileSync(npmrc, 'auto-install-peers=false\n');
    const changed = new Date(initialTime.getTime() + 2000);
    utimesSync(npmrc, changed, changed);
    assert.doesNotMatch(runCheck(), cached);
    assert.match(runCheck(), cached);
  });

  await t.test('editing website/package.json invalidates workspaceInstall cache', () => {
    writeJson(websiteManifest, { name: 'website', version: '0.0.0', dependencies: { a: '2.0.0' } });
    const changed = new Date(initialTime.getTime() + 4000);
    utimesSync(websiteManifest, changed, changed);
    assert.doesNotMatch(runCheck(), cached);
    assert.match(runCheck(), cached);
  });
});
