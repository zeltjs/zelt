import { ESLint } from 'eslint';
import { resolve, sep } from 'node:path';

const projects = process.argv.slice(2);
const eslint = new ESLint();
const results = await eslint.lintFiles(projects);
const formatter = await eslint.loadFormatter('stylish');

const reports = {};
for (const project of projects) {
  const prefix = resolve(project) + sep;
  const files = results.filter(result => result.filePath.startsWith(prefix));
  if (!files.length) throw new Error(`No ESLint results for ${project}`);
  reports[project] = {
    success: files.every(file => file.errorCount === 0),
    terminalOutput: await formatter.format(files),
  };
}
process.send(reports);
