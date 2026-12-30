# Build and validation contracts

- `tsdown` owns published `dist/` files. TypeScript project-reference checking
  writes declarations and incremental state to `.typebuild/` only.
- Typechecking runs after distribution builds and checks each project source.
  Consumer checks use the public declarations installed from distribution artifacts.
- pnpm owns dependency installation, linking, lockfiles, and native build lifecycles.
  Validation scripts never edit files inside `node_modules` or inspect `.pnpm` layout.
- Local integration apps link the workspace packages. The CLI loads the same
  example for Studio extraction. The UI reads only its saved snapshot.
- Integration modes retain their own dependency resolution. Switching modes selects the matching
  lockfile and asks pnpm to reconcile the active installation.
- Studio identifies packages using package metadata and module resolution, including
  workspace symlinks. Packaging fixtures must not compensate for resolver failures.
- Vite+ orders workspace scripts and tracks file reads and writes. A cache hit and a real task
  execution must leave the same outputs; correctness must not require a build hook.
- The package smoke job installs public tarballs without a repository checkout.
  The consumer must resolve exports and types, run the CLIs and serve an
  in-process HTTP request without access to workspace dependencies.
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

## Isolated package smoke test

The CI build runs `pnpm run prepare:package-smoke` after building the workspace.
It creates a fresh `.tmp/package-smoke/` with a consumer, the pinned toolchain
and one tarball per public package. The upload expires after one day. The
second job downloads only that directory and runs `pnpm install` and
`pnpm test`. Local tarball overrides keep transitive Zelt imports on the PR.

For a local check, copy the prepared directory to a clean environment with
the pinned Node and pnpm versions and no ancestor workspace. Running the app
inside the checkout can hide missing dependencies. Use a fresh directory on
every run. The smoke test checks ESM and CommonJS resolution, imports Node
compatible entry points, generates a client with `zelt-hono`, checks public
types with TypeScript, and runs the decorated application with both `tsx`
and Node.js using the output of `tsc`. On runtimes without `Symbol.metadata`,
the test also verifies that importing the compiled controller fails with a
diagnostic before retrying with a metadata preload in a fresh process. It
does not start a server or run Electron, Bun or Workers.

## Integration and project checks

Mode lockfiles are generated consumer state under `.zelt/locks/`. Initial
preparation resolves that mode's dependencies; later preparation retains pnpm's
resolved choices while updating local package references. Installation then uses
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
Generated-file comparisons and the verification footer run outside the cache.
The Studio check extracts the EC example to a temporary file and compares
it with the committed snapshot. Extractor tests own line ranges, excerpts
and source visibility. UI tests only consume the snapshot.
