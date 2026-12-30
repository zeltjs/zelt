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
  writeFileSync(join(cwd, 'tsconfig.json'), '{"include":["packages/**/*.ts"]}');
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
    join(workspace, 'node_modules/eslint/bin/eslint.js'),
    '--config', join(workspace, 'eslint.config.mjs'), '-f', 'json', 'packages/core/src/wrong.ts',
  ], { cwd, encoding: 'utf8', timeout: 60000 });
  assert.equal(result.status, 1, result.stderr + result.stdout);
  const codes = new Set(JSON.parse(result.stdout)[0].messages.map(({ ruleId }) => ruleId));
  for (const code of [
    'zelt/double-dot-naming', 'zelt/decorator-file-naming', 'zelt/config-di-scope',
    'zelt/no-generic-error-constructor', 'zelt/no-overload-cast', '@9wick/strict-type-rules/no-as-assertion',
    'no-restricted-syntax', '@typescript-eslint/no-floating-promises',
  ]) assert.ok(codes.has(code), `Missing diagnostic: ${code}`);
});

test('Biome rejects value imports used only as types', (t) => {
  const temporary = join(workspace, '.tmp');
  mkdirSync(temporary, { recursive: true });
  const cwd = mkdtempSync(join(temporary, 'import-policy-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  copyFileSync(join(workspace, 'biome.json'), join(cwd, 'biome.json'));
  copyFileSync(join(workspace, '.gitignore'), join(cwd, '.gitignore'));
  const file = 'ticket.types.ts';
  writeFileSync(join(cwd, file), "import { User } from './user.types';\n\nexport type Ticket = { author: User };\n");
  const result = spawnSync(process.execPath, [
    join(workspace, 'node_modules/@biomejs/biome/bin/biome'), 'check',
    file,
  ], { cwd, encoding: 'utf8', timeout: 60000 });
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.match(result.stderr, /lint\/style\/useImportType/);
});
