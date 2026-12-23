import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const config = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8'));
// Keep the existing root tsconfig as the authoritative inspection scope.
const projects = config.references.map((reference) => {
  const manifest = JSON.parse(readFileSync(join(root, reference.path, 'package.json'), 'utf8'));
  if (typeof manifest.name !== 'string' || typeof manifest.scripts?.typecheck !== 'string') {
    throw new Error(`Expected a workspace typecheck target: ${reference.path}`);
  }
  return manifest.name;
});
const args = process.argv.slice(2);
const targets = ['typecheck'];
if (args[0] === '--precommit') {
  args.shift();
  projects.push(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).name);
  targets.push('precommit-workspace');
} else {
  args.unshift('--parallel=2');
}
const result = spawnSync('pnpm', [
  'nx', 'run-many', '-t', targets.join(','), `--projects=${projects.join(',')}`,
  ...args,
], { cwd: root, stdio: 'inherit' });
if (result.error) throw result.error;
if (result.signal) process.exit(128 + constants.signals[result.signal]);
process.exitCode = result.status ?? 1;
