import { accessSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
for (const name of Object.keys(dependencies)) {
  const pkg = JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8'));
  // Runtime-specific subpaths can be resolved without starting Electron, Bun or Workers.
  for (const entry of Object.keys(pkg.exports)) {
    const specifier = name + entry.slice(1);
    accessSync(fileURLToPath(import.meta.resolve(specifier)));
    require.resolve(specifier);
  }
  // The Workers entry requires the cloudflare:workers runtime.
  if (pkg.exports['.'] && name !== '@zeltjs/adapter-cloudflare-workers') {
    await import(name);
    require(name);
  }
}
