import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const config = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8'));
// Keep the existing root tsconfig as the authoritative inspection scope.
const projects = config.references.map((reference) => {
  const projectDir = join(root, reference.path);
  const manifest = JSON.parse(readFileSync(join(projectDir, 'package.json'), 'utf8'));
  const hasViteConfig =
    existsSync(join(projectDir, 'vite.config.mjs')) ||
    existsSync(join(projectDir, 'vite.config.ts'));
  if (
    typeof manifest.name !== 'string' ||
    (typeof manifest.scripts?.typecheck !== 'string' && !hasViteConfig)
  ) {
    throw new Error(`Expected a workspace typecheck target: ${reference.path}`);
  }
  return manifest.name;
});
const args = process.argv.slice(2);
if (args[0] === '--precommit') {
  args.shift();
  projects.push('@examples/*');
} else {
  const build = spawnSync('pnpm', ['run', 'test:prepare'], { cwd: root, stdio: 'inherit' });
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status ?? 1);
}
const result = spawnSync('pnpm', [
  'exec', 'vp', 'run', '--cache', '--concurrency-limit', '2',
  ...projects.flatMap((project) => ['-F', project + '...']), 'typecheck', ...args,
], { cwd: root, stdio: 'inherit' });
if (result.error) throw result.error;
if (result.signal) process.exit(128 + constants.signals[result.signal]);
process.exitCode = result.status ?? 1;
