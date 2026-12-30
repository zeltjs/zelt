# Build and validation contracts

- `tsdown` owns published `dist/` files. TypeScript project-reference checking
  writes declarations and incremental state to `.typebuild/` only.
- Typechecking runs after distribution builds and checks each project source.
  Consumer checks use the public declarations installed from distribution artifacts.
- pnpm owns dependency installation, linking, lockfiles, and native build lifecycles.
  Validation scripts never edit files inside `node_modules` or inspect `.pnpm` layout.
- Local integration consumers install immutable distribution artifacts. A changed
  artifact has a different path; existing artifacts are never overwritten.
- Integration modes retain their own dependency resolution. Switching modes selects the matching
  lockfile and asks pnpm to reconcile the active installation.
- Studio identifies packages using package metadata and module resolution, including
  workspace symlinks. Packaging fixtures must not compensate for resolver failures.
- Vite+ orders workspace scripts and tracks file reads and writes. A cache hit and a real task
  execution must leave the same outputs; correctness must not require a build hook.
- Each distribution archive must match the current package name, version,
  built files and CLI launchers. Its index must identify the archive by SHA-256.
- Installation and execution use the same Node runtime. Native dependencies use
  their supported installation lifecycle rather than an application postinstall rebuild.
- All GitHub workflows share the root-pinned Node/pnpm setup. Store caches include
  the actual Node and pnpm versions and the workflow: a faster website job must
  not prevent CI from retaining the native builds made by its integration consumers.
- Root discovery and dependency canonicalization share the same application
  boundary. Public JSON exports are data and are excluded from class lookup after
  module resolution; JavaScript import failures remain errors.
- Without an explicit application boundary, installed packages and export
  directories identify distributions. Root-level entries do not claim every
  application source file. Node resolves legacy `main` paths, including paths
  without `./`.
- Export conditions and concrete wildcard subpaths use Node's module resolver.
  Wildcard entries expand lazily within the published target directory; JSON,
  declarations, source maps, and static assets are excluded from class lookup.
  Legacy workspace entries use Node's directory resolution rather than requiring
  a package self-reference.

Workspace tests check Zelt's scripts, configuration and artifacts through the
results a consumer can observe. Cache hit counts, package manager messages
and executable shim layouts are not pass criteria. A separate dependency
acceptance test needs a specific compatibility risk, its impact on Zelt,
and a reason ordinary integration coverage cannot detect it.

Verification must cover a fresh checkout, unchanged reruns, changed public types
and distributions, mode transitions, workspace and installed package resolution,
and failure propagation. Existing source, consumer, distribution, documentation,
lint, exception, snapshot, and runtime checks remain in the validation entry point.

TypeScript references include workspace test dependencies so incremental checking
tracks their changes. `auth-session` maps its own public name to `src/index.ts`
while checking source: this preserves declaration merging in its tests after the
compiler output is moved away from the published entry. Consumer checks still
resolve the packaged declarations without that source mapping.

Vite+ caches the current distribution archive and its index, not the whole artifact
history. Integration preparation explicitly materializes immutable installable
packages from that archive after either a cache hit or a real pack. The website and
tinyjs builds own their generated files independently of library `dist/`.

Mode lockfiles are generated consumer state under `.zelt/locks/`. Initial
preparation resolves that mode's dependencies; later preparation retains pnpm's
resolved choices while updating local artifact references. Installation then uses
the prepared lockfile with `--frozen-lockfile`. This does not claim reproducible
third-party resolution across fresh checkouts without those generated lockfiles.

Composite typechecking emits declarations only; its JavaScript is never a runtime
input. The no-emit Studio UI project explicitly enables incremental checking so
TypeScript retains semantic state instead of expecting nonexistent JavaScript
outputs on every invocation.

Project ordering and task reuse belong to Vite+. Each package's checker runs the
TypeScript program with `--project --incremental`, rather than nesting `--build`
orchestrators. A regression fixture verifies that changing only an imported
published declaration still invalidates checking. `tsc --build` can otherwise
report the consumer up to date because its referenced `.typebuild` declaration
has not changed. The root command derives its project selection from the existing
root `tsconfig.json` references, preserving the inspection scope. Run
`pnpm typecheck` to build prerequisites and check that scope.

`pnpm build` runs package, example and website builds in dependency order.
For a single package and its dependencies use
`pnpm exec vp run --cache -t @zeltjs/cli#build`. Studio UI checks its types
before bundling. The CLI copies the UI during its build so that a restored CLI
contains the same assets as a clean build.

`pnpm format:check` runs Biome. `pnpm lint` builds the local plugin and runs
ESLint, Oxlint and the core layer check. Precommit checks staged files without
rewriting them. Vite+ schedules the existing checks. Run
`pnpm exec vp run --dry-run validation` to inspect which checks will run
again and `pnpm exec vp run --dry-run suite` for the Vitest suite.
Vite+ tracks files read by each check, including files opened by test workers.
Temporary test workspaces under `.tmp/` are excluded from the fingerprint.
After `pnpm run distribution`, run `pnpm exec vp run verify-distribution`
to compare each archive with the workspace. A rebuild and a cache hit must
satisfy the same checks. Generated-file comparisons and the verification
footer run outside the cache.
