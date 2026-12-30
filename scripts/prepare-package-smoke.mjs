import { execFileSync } from 'node:child_process';
import { cpSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const { packageManager, volta } = read('package.json');
const target = resolve('.tmp/package-smoke');
// A reused consumer directory could satisfy imports with files from an earlier run.
mkdirSync('.tmp', { recursive: true });
mkdirSync(target);
const packages = globSync('packages/*/package.json').map(read).filter((pkg) => !pkg.private);
if (!packages.length) throw new Error('No public packages found');
const dependencies = Object.fromEntries(packages.map(({ name }) => [
  name, `file:./${name.replace('@', '').replace('/', '-')}.tgz`,
]));
execFileSync('pnpm', [
  '-r', ...packages.flatMap(({ name }) => ['--filter', name]),
  'pack', '--out', join(target, '%s.tgz'),
], { stdio: 'inherit' });

cpSync('scripts/package-smoke', target, { recursive: true });
// Transitive workspace dependencies must resolve to the same tarballs as direct imports.
writeFileSync(join(target, 'package.json'), JSON.stringify({
  private: true,
  type: 'module',
  packageManager,
  volta,
  scripts: {
    test: 'node exports.mjs && zelt --help && zelt-hono generate --config zelt.config.ts && tsc && node compiled.mjs && node --import ./metadata.mjs build/request.js && tsx request.ts && node build/require.cjs',
  },
  dependencies,
  devDependencies: {
    hono: read('packages/core/node_modules/hono/package.json').version,
    tsx: read('packages/cli/node_modules/tsx/package.json').version,
    typescript: read('node_modules/typescript/package.json').version,
    '@types/node': read('node_modules/@types/node/package.json').version,
  },
  pnpm: { overrides: dependencies },
}, null, 2) + '\n');
