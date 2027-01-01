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

## ワークスペースのファイル分類とキャッシュ設計原則

ビルド・検証・テストで扱うファイルと状態は、役割の異なる 4 つに分類し、置き場所とキャッシュ設定をこの分類と 1 対 1 に一致させる。

### ファイルと状態の 4 分類

1. **ソース・設定（Source）**
   - git 管理されるコード、設定、ロックファイル、コミット済み生成物。
   - すべてのタスクにとって正当な入力。
2. **タスク成果物（Build Artifacts）**
   - 上流タスクが決定的に生成し、下流タスクや配布先が消費する出力（`packages/*/dist/`、`website/build/`、`packages/*/.typebuild/*.d.ts`）。
   - L1 タスクキャッシュが出力として保存・復元し、下流タスクの正当な入力になる。
   - `packages/*/.typebuild/` は TypeScript の `composite` / `--incremental` 仕様上、中間宣言（`*.d.ts`）と増分情報（`.tsbuildinfo`）が不可分なペアを構成するため、セットで扱う。
3. **キャッシュ（L1 / L2 の 2 層）**
   - タスクの意味的な結果を変えてはならない派生状態。役割により 2 層に分ける。
   - **L1（タスク結果キャッシュ）**: `node_modules/.vite/task-cache`。ソースと上流成果物が変わっていなければ、タスクの実行自体をスキップして成果物とログを復元する。
   - **L2（ツール内部の増分キャッシュ）**: L1 がミスして実実行するときだけ途中計算を再利用して高速化する内部状態（`**/node_modules/.cache/**`、`**/node_modules/.vite/vitest/**`、`**/node_modules/.vitest-cache/**`、`.throw-trace/**`、`.codepolicy/cache`、`packages/*/.typebuild/.tsbuildinfo`、`website/.docusaurus/**`）。
4. **一時作業領域（Scratch）と別スコープ状態（Consumer Sandbox）**
   - **Scratch**: テストや検証の実行中だけ作って捨てる一時領域。ルートまたは各パッケージの `.tmp/`（概念として `**/.tmp/**`）、または `os.tmpdir()` / インメモリ（`:memory:`）に閉じ込め、ソースツリーを散らかさない。
   - **Consumer Sandbox**: `integration/*/` 配下に `switch-mode.sh` がインプレース展開する外部消費者インストール状態（`integration/.gitignore` が定義する `package.json`、`pnpm-lock.yaml`、`node_modules/`、`.zelt/`、`src/generated/`）。Studio スナップショット抽出が `integration/ec-backend/src/` の安定したパスを前提とするためインプレースに置くが、ワークスペース検証タスクの入力には含めない。

### 守るべき不変条件

1. **L1 と L2 の単方向分離と自出力の非入力化**: L1 タスクキャッシュは L2 キャッシュおよび自タスクの出力ディレクトリ（`dist/`・`build/`・`.typebuild/`）を「入力」にしない（前回実行の残りや L2 の差分が L1 の指紋を変えてはならない）。またディレクトリ単位の除外は親ディレクトリの `readdir` 変化も防ぐため、ディレクトリ本体（`!dir`）と配下（`!dir/**`）の両方を除外する。L1 の「出力」には成果物だけを保存し、L2 専用ディレクトリをアーカイブしない。L2 や独自出力を持つコマンドを L1 でキャッシュする場合は、`package.json` スクリプトの無防備な `--cache` ではなく、`vite.config` のタスク定義で共通契約（`scripts/vite-tasks.mjs`）を宣言する。
2. **TypeScript `.typebuild/` の自己除外と上流追跡**: 各パッケージの `typecheck` タスクは自パッケージの `.typebuild/**` と全パッケージの `.tsbuildinfo` を L1 入力から除外し、上流パッケージの `.typebuild/*.d.ts` および `dist/*.d.ts` の変更は正当な入力として追跡する。`composite` パッケージは `.typebuild/**` を L1 出力として復元し、`noEmit` パッケージ（`studio-ui`）は L1 出力を空にする。
3. **Scratch の `.tmp/` 一本化**: テストや検証スクリプトはルート直下や独自名の隠しディレクトリ（`./data/`、`website/.generated/` 等）に作業ファイルを作らない。パッケージ固有の `node_modules` 解決が必要な場合も、そのパッケージ配下の `.tmp/` を使う。
4. **Worktree 間共有（`worktree-cache-copy`）のリロケート可能性基準**:
   - L1 の正しさをコピー元 worktree の一致に依存させない（不変条件 1 が守られていれば、別 worktree 由来でも L1 は壊れない）。
   - `worktree-cache-copy.config.jsonc` に載せる対象は、**別 worktree の絶対パスへコピーしても実際にヒットする（リロケート可能な）キャッシュだけ**に限定する（現在: `node_modules/.vite/task-cache`、`packages/*/.typebuild`、`.throw-trace/cache.json`、`.codepolicy/cache`）。worktree 絶対パスをキーに含む L2（`node_modules/.vitest-cache`、`website/node_modules/.cache/rspack`）や高速化しない実行順ヒント（`**/node_modules/.vite/vitest`）は同一 worktree 内の L2 としてのみ利用し、worktree 間ではコピーしない。
