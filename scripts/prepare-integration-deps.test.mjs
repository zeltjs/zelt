import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const prepare = fileURLToPath(new URL('./prepare-integration-deps.mjs', import.meta.url));

test('integration preparation preserves the selected installation and per-mode locks', (t) => {
  mkdirSync('.tmp', { recursive: true });
  const root = mkdtempSync(join(process.cwd(), '.tmp', 'integration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'consumer');
  const sample = join(root, 'sample');
  mkdirSync(app);
  mkdirSync(sample);
  writeFileSync(join(sample, 'package.json'), JSON.stringify({ name: 'sample', version: '1.0.0' }));
  writeFileSync(join(sample, 'index.js'), 'module.exports = 1;');
  execFileSync('pnpm', ['pack', '--out', join(root, 'sample.tgz')], { cwd: sample });
  writeFileSync(join(sample, 'index.js'), 'module.exports = 2;');

  const select = (mode, spec, scripts = {}) => {
    writeFileSync(join(app, 'package.json'), JSON.stringify({
      private: true, dependencies: { sample: spec }, scripts,
    }));
    const result = spawnSync(process.execPath, [prepare, app, mode], {
      cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, npm_config_offline: 'true' },
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result.status;
  };
  const assertInstalledValue = (expected) => {
    execFileSync(process.execPath, [
      '-e', "require('node:assert/strict').equal(require('sample'), Number(process.argv[1]))",
      String(expected),
    ], { cwd: app });
  };
  const lock = (mode) => readFileSync(join(app, '.zelt', 'locks', mode + '.yaml'), 'utf8');

  assert.equal(select('pack', 'file:../sample.tgz'), 0);
  assertInstalledValue(1);
  const packedLock = lock('pack');
  assert.equal(select('dist', 'link:../sample'), 0);
  assertInstalledValue(2);
  const linkedLock = lock('dist');
  assert.equal(lock('pack'), packedLock);

  rmSync(join(app, 'node_modules'), { recursive: true });
  assert.equal(select('pack', 'file:../sample.tgz'), 0);
  assertInstalledValue(1);
  assert.equal(readFileSync(join(app, 'pnpm-lock.yaml'), 'utf8'), packedLock);
  assert.equal(lock('dist'), linkedLock);

  // The failed installation must produce a different candidate lock to catch a premature save.
  assert.notEqual(select('dist', 'file:../sample.tgz', { postinstall: 'node -e "process.exit(23)"' }), 0);
  assert.notEqual(readFileSync(join(app, 'pnpm-lock.yaml'), 'utf8'), linkedLock);
  assert.equal(lock('dist'), linkedLock);
});
