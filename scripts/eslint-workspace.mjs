import { fork } from 'node:child_process';

// The whole workspace exceeds a 5 GiB heap. Limit the lifetime of each TypeScript
// project service while sharing declarations across smaller workspaces.
const groupSize = 5;

function lint(root, projects) {
  return new Promise((resolve, reject) => {
    const child = fork(new URL('./eslint-worker.mjs', import.meta.url), projects, {
      cwd: root,
      execArgv: ['--max-old-space-size=3072'],
    });
    let reports;
    child.once('message', message => { reports = message; });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0 && reports) resolve(reports);
      else reject(new Error(`ESLint failed for ${projects.join(', ')} (${signal ?? code})`));
    });
  });
}

export default async function execute(_options, context) {
  const project = context.projectsConfigurations.projects[context.projectName].root;
  const report = (await lint(context.root, [project]))[project];
  process.stdout.write(report.terminalOutput);
  return report;
}

export async function batch(graph, options, _overrides, context) {
  const tasks = Object.values(graph.tasks);
  const small = tasks.filter(task => !options[task.id].isolated);
  const groups = tasks.filter(task => options[task.id].isolated).map(task => [task]);
  for (let i = 0; i < small.length; i += groupSize) groups.push(small.slice(i, i + groupSize));

  const project = task => context.projectsConfigurations.projects[task.target.project].root;
  const runGroups = async (groups) => {
    const results = {};
    for (const group of groups) {
      const startTime = Date.now();
      const reports = await lint(context.root, group.map(project));
      const endTime = Date.now();
      for (const task of group) {
        results[task.id] = { ...reports[project(task)], startTime, endTime };
      }
    }
    return results;
  };
  const workers = [0, 1].map(index => runGroups(groups.filter((_, i) => i % 2 === index)));
  return Object.assign({}, ...await Promise.all(workers));
}
