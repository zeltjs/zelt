import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const files = (directory) => readdirSync(directory, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
  .sort();

test('workspace distributions contain the current build and CLI launchers', async (t) => {
  const packages = globSync('packages/*/package.json')
    .map((file) => ({ root: dirname(file), manifest: json(file) }))
    .filter(({ manifest }) => manifest.scripts?.distribution);
  assert.ok(packages.length, 'No distribution packages found');
  mkdirSync('.tmp', { recursive: true });
  for (const { root, manifest } of packages) {
    await t.test(manifest.name, (t) => {
      const artifacts = join(root, '.artifacts');
      const archive = readFileSync(join(artifacts, 'current.tgz'));
      const hash = createHash('sha256').update(archive).digest('hex');
      assert.deepEqual(json(join(artifacts, 'current.json')), {
        tarball: `${hash}.tgz`,
        directory: `${hash}/package`,
      });

      // Inspect the actual archive even when a previous extraction is still installed.
      const temp = mkdtempSync('.tmp/distribution-');
      t.after(() => rmSync(temp, { recursive: true, force: true }));
      execFileSync('tar', ['-xzf', '-', '-C', temp], { input: archive });
      const unpacked = join(temp, 'package');
      const packed = json(join(unpacked, 'package.json'));
      assert.equal(packed.name, manifest.name);
      assert.equal(packed.version, manifest.version);
      assert.deepEqual(packed.bin, manifest.bin);
      const build = files(join(root, 'dist'));
      assert.ok(build.length, 'Empty build');
      assert.deepEqual(files(join(unpacked, 'dist')), build);
      for (const path of [...build.map((name) => join('dist', name)), ...Object.values(manifest.bin ?? {})]) {
        assert.ok(readFileSync(join(root, path)).equals(readFileSync(join(unpacked, path))),
          `Archive differs from current workspace: ${join(root, path)}`);
      }
    });
  }
});
