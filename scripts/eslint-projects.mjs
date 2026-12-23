import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const createNodes = [
  '{packages,examples}/*/package.json',
  (files, options, { workspaceRoot }) => files.map(file => {
    const manifest = JSON.parse(readFileSync(join(workspaceRoot, file), 'utf8'));
    if (!manifest.scripts?.lint) return [file, {}];
    const target = { executor: '.:eslint', options: { isolated: options.isolated.includes(manifest.name) } };
    return [file, { projects: { [dirname(file)]: { targets: { 'lint:eslint': target } } } }];
  }),
];
