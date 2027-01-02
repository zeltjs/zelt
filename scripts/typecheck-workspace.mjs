import { spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const filters = ['-F', '@zeltjs/*'];
const args = process.argv.slice(2);
if (args[0] === '--precommit') {
  args.shift();
  filters.push('-F', '@examples/*');
} else {
  const build = spawnSync('pnpm', ['run', 'test:prepare'], { cwd: root, stdio: 'inherit' });
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status ?? 1);
}
const result = spawnSync('pnpm', [
  'exec', 'vp', 'run', '--cache', '--concurrency-limit', '2',
  ...filters, 'typecheck', ...args,
], { cwd: root, stdio: 'inherit' });
if (result.error) throw result.error;
if (result.signal) process.exit(128 + constants.signals[result.signal]);
process.exitCode = result.status ?? 1;
