// Workspace-wide Vite+ L1 task cache contract.
// See docs/build-and-validation.md ("ワークスペースのファイル分類とキャッシュ設計原則")
// for the file classification and invariants that these lists encode.

/**
 * Exclude both the directory entry itself (seen by parent readdir) and everything inside it.
 * @param {string} dir
 */
const excludeDir = (dir) => [`!${dir}`, `!${dir}/**`];

export const SCRATCH_EXCLUDES = [...excludeDir('**/.tmp')];

export const L2_CACHE_EXCLUDES = [
  ...excludeDir('**/node_modules/.cache'),
  ...excludeDir('**/node_modules/.vite'),
  ...excludeDir('**/node_modules/.vitest-cache'),
  ...excludeDir('.throw-trace'),
  ...excludeDir('.codepolicy'),
  '!packages/*/.typebuild/.tsbuildinfo',
  ...excludeDir('website/.docusaurus'),
];

// Mirrors integration/.gitignore so in-place consumer installs never pollute workspace L1 inputs.
export const CONSUMER_SANDBOX_EXCLUDES = [
  '!integration/*/package.json',
  '!integration/*/pnpm-lock.yaml',
  ...excludeDir('integration/*/node_modules'),
  ...excludeDir('integration/*/.zelt'),
  ...excludeDir('integration/*/src/generated'),
];

export const WORKSPACE_NON_INPUT_PATTERNS = [
  ...SCRATCH_EXCLUDES,
  ...L2_CACHE_EXCLUDES,
  ...CONSUMER_SANDBOX_EXCLUDES,
];

/** @param {string} pattern */
const fromWorkspace = (pattern) => ({ pattern, base: /** @type {const} */ ('workspace') });

export const WORKSPACE_NON_INPUTS = WORKSPACE_NON_INPUT_PATTERNS.map(fromWorkspace);

/** @param {string | string[]} command */
export const workspaceCheckTask = (command) => ({
  command,
  cache: {
    input: [{ auto: true }, ...WORKSPACE_NON_INPUTS],
    output: [],
  },
});

/** @param {{ build?: string | false; typecheck?: boolean }} [options] */
export const packageTasksConfig = ({ build = 'tsdown', typecheck = true } = {}) => ({
  run: {
    tasks: {
      ...(build === false
        ? {}
        : {
            build: {
              command: build,
              cache: {
                // Own dist is this task's output; upstream dist/** remains tracked.
                input: [{ auto: true }, ...excludeDir('dist'), ...WORKSPACE_NON_INPUTS],
                output: ['dist/**'],
              },
            },
          }),
      ...(typecheck
        ? {
            typecheck: {
              command: 'node ../../scripts/typecheck-project.mjs',
              cache: {
                // Own .typebuild is this task's incremental state; upstream .typebuild/*.d.ts remains tracked.
                input: [{ auto: true }, ...excludeDir('.typebuild'), ...WORKSPACE_NON_INPUTS],
                output: ['.typebuild/**'],
              },
            },
          }
        : {}),
    },
  },
});

export const studioUiRunConfig = () => ({
  tasks: {
    typecheck: {
      command: 'node ../../scripts/typecheck-project.mjs',
      cache: {
        input: [{ auto: true }, ...excludeDir('.typebuild'), ...WORKSPACE_NON_INPUTS],
        output: [],
      },
    },
    build: {
      command: 'node ../../scripts/typecheck-project.mjs && vite build',
      cache: {
        input: [
          { auto: true },
          ...excludeDir('dist'),
          ...excludeDir('.typebuild'),
          ...WORKSPACE_NON_INPUTS,
        ],
        output: ['dist/**'],
      },
    },
  },
});

export const websiteConfig = () => ({
  run: {
    tasks: {
      build: {
        command: 'docusaurus build',
        cache: {
          input: [{ auto: true }, ...excludeDir('build'), ...WORKSPACE_NON_INPUTS],
          output: ['build/**'],
        },
      },
    },
  },
});
