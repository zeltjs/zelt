import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const nxDirectory = join(workspace, 'node_modules', 'nx');
const nxManifest = JSON.parse(readFileSync(join(nxDirectory, 'package.json'), 'utf8'));
const nxBin = join(nxDirectory, nxManifest.bin.nx);
const vitestDirectory = join(workspace, 'node_modules', 'vitest');
const vitestManifest = JSON.parse(readFileSync(join(vitestDirectory, 'package.json'), 'utf8'));
const vitestBin = join(vitestDirectory, vitestManifest.bin.vitest);

const success = (result) => {
  assert.equal(result.error, undefined, result.stdout + result.stderr);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return stripVTControlCharacters(result.stdout);
};

const discoveredDirs = new Set();

for (const parent of ['packages', 'examples']) {
  for (const dirent of readdirSync(join(workspace, parent), { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!dirent.isDirectory()) continue;
    const dir = join(workspace, parent, dirent.name);
    if (readdirSync(dir).some((file) => /^vitest\.config\./.test(file))) {
      discoveredDirs.add(`${parent}/${dirent.name}`);
    }
  }
}

// Query root Vitest directly so projects without a dedicated vitest.config.*
// cannot silently drop out of Nx execution when test files are added to them.
const vitestList = success(
  spawnSync(process.execPath, [vitestBin, 'list', '--filesOnly'], {
    cwd: workspace,
    encoding: 'utf8',
    timeout: 60000,
  }),
);
const listedFiles = vitestList
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);
assert.ok(listedFiles.length > 0, 'root vitest list must collect workspace test files');

for (const line of listedFiles) {
  const filePath = line.replace(/^\[[^\]]+\]\s+/, '');
  const [parent, entry] = filePath.split('/');
  if (parent === 'packages' || parent === 'examples') {
    discoveredDirs.add(`${parent}/${entry}`);
  }
}

const vitestProjects = [];
for (const relDir of [...discoveredDirs].sort()) {
  const manifest = JSON.parse(readFileSync(join(workspace, relDir, 'package.json'), 'utf8'));
  vitestProjects.push(manifest.name);
  assert.match(
    manifest.scripts?.test ?? '',
    /^(?:pnpm -w run test:prepare && )?vitest run$/,
    `${manifest.name} (${relDir}) test script must run full vitest suite`,
  );
}

const nxTestProjects = new Set(
  success(
    spawnSync(process.execPath, [nxBin, 'show', 'projects', '--with-target=test'], {
      cwd: workspace,
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, NX_DAEMON: 'false', NX_ISOLATE_PLUGINS: 'false', CI: 'true' },
    }),
  )
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean),
);

const missing = vitestProjects.filter((name) => !nxTestProjects.has(name));
assert.deepEqual(missing, [], `Nx test targets missing Vitest projects: ${missing.join(', ')}`);

console.log(
  `verify-test-coverage: verified ${vitestProjects.length} Vitest projects covered by Nx test targets`,
);
