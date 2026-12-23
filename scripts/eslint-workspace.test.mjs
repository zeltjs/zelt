import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { batch } from './eslint-workspace.mjs';

test('a lint error in one workspace does not fail a sibling sharing the same ESLint process', async t => {
  const temporary = join(import.meta.dirname, '../.tmp');
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(join(temporary, 'lint-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'eslint.config.mjs'),
    "export default [{ rules: { 'no-debugger': 'error', 'no-alert': 'warn' } }];");
  const projects = { app: { root: 'packages/app' }, lib: { root: 'packages/lib' } };
  for (const project of Object.values(projects)) {
    await mkdir(join(root, project.root), { recursive: true });
  }
  await writeFile(join(root, projects.app.root, 'main.js'), 'debugger;');
  await writeFile(join(root, projects.lib.root, 'index.js'), 'alert(1);');
  const tasks = Object.keys(projects).map(id => ({ id, target: { project: id } }));
  const result = await batch({ tasks }, { app: {}, lib: {} }, {}, {
    root, projectsConfigurations: { projects },
  });
  assert.equal(result.app.success, false);
  assert.match(result.app.terminalOutput, /no-debugger/);
  assert.equal(result.lib.success, true);
  assert.match(result.lib.terminalOutput, /no-alert/);
  assert.doesNotMatch(result.lib.terminalOutput, /no-debugger/);
});
