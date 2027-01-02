import { globSync } from 'node:fs';
import { resolve } from 'node:path';
import madge from 'madge';

// Madge applies excludeRegExp after traversal, so filter both entry points and imports.
const files = globSync('{packages,examples}/**/*.{ts,tsx,js,mjs}', {
  exclude: [
    '**/node_modules',
    '**/dist',
    '**/coverage',
    '**/generated',
    '**/*.d.ts',
    'examples/tinyjs-desktop/backend',
    'examples/tinyjs-desktop/frontend/app.js',
  ],
});
const sources = new Set(files.map((file) => resolve(file)));
const graph = await madge(files, {
  baseDir: process.cwd(),
  dependencyFilter: (file) => sources.has(file),
});
const cycles = graph.circular();
for (const cycle of cycles) console.error(cycle.join(' → '));
console.log(`Checked ${files.length} files, found ${cycles.length} circular dependencies.`);
if (cycles.length) process.exitCode = 1;
