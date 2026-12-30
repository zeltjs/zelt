import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const workspace = fileURLToPath(new URL('../', import.meta.url));

test('the workspace lint policy detects DI, boundary and unsafe conversion violations', (t) => {
  const temporary = join(workspace, '.tmp');
  mkdirSync(temporary, { recursive: true });
  const cwd = mkdtempSync(join(temporary, 'lint-policy-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'packages/core/src'), { recursive: true });
  mkdirSync(join(cwd, 'scripts'));
  copyFileSync(join(workspace, 'scripts/lint-rules.mjs'), join(cwd, 'scripts/lint-rules.mjs'));
  writeFileSync(join(cwd, 'package.json'), '{"private":true,"type":"module"}');
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'packages: []\n');
  writeFileSync(join(cwd, 'vite.config.mjs'), "export { default } from '../../vite.config.mjs';\n");
  writeFileSync(join(cwd, 'packages/core/src/wrong.ts'), `
    import { OtherConfig } from './other.config';
    @Injectable()
    class GoodService {}
    inject(OtherConfig);
    new Error('raw');
    new HTTPException();
    const value = input as string;
    function narrow(input: unknown): string;
    function narrow(input: unknown): unknown { return input; }
    Promise.resolve();
  `);
  const result = spawnSync(process.execPath, [
    join(workspace, 'node_modules/vite-plus/bin/vp'), 'lint', '--no-ignore=vcs', '-f', 'json', 'packages',
  ], { cwd, encoding: 'utf8', timeout: 60000 });
  assert.equal(result.status, 1, result.stderr + result.stdout);
  const codes = new Set(JSON.parse(result.stdout).diagnostics.map(({ code }) => code));
  for (const code of [
    'zelt(double-dot-naming)', 'zelt(decorator-file-naming)', 'zelt(config-di-scope)',
    'zelt(no-generic-error-constructor)', 'zelt(no-overload-cast)', 'strict(no-as-assertion)',
    'policy(no-restricted-syntax)', 'typescript(no-floating-promises)',
  ]) assert.ok(codes.has(code), `Missing diagnostic: ${code}`);
});
