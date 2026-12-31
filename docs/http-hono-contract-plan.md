# HTTP の公開契約と Hono の実行境界を分ける計画

実装の基準は `origin/main` の `bbac768e`。以下の「現行」は変更前を指す。
[設計ポリシー](zeltjs-design-philosophy.md) と [Blueprint / Realize の全体像](../website/i18n/ja/docusaurus-plugin-content-docs/current/big-picture.md) を判断基準にする。

## 目的と採用する構成

現行実装では、Hono の型（`RequestContext`・`HTTPException`）だけでなく実行モデル（`next(): Promise<void>` と共有応答状態 `c.res` / `c.finalized`）が Zelt の公開契約に漏れている。また、HTTP の Blueprint（静的設計情報）と Realize（実行時のルーティング構築）が別々に宣言を解釈している。

これを解消するため、**Hono のアプリケーションを内部実装として残しつつ、Zelt が Blueprint からルートごとに 1 つの合成済み handler を作り、Hono に登録する構成**を採る。

- Hono に任せる範囲：Fetch API との接続、URL ルーティング、パスパラメータ抽出、HEAD 処理、保守される HTTP プロトコル処理（上流のセキュリティ修正を取り込める状態を保つ）。
- Zelt が担う範囲：Blueprint の保持、Blueprint ＋ デコレータからの経路導出、DI 解決、middleware の関数合成、`HttpReply` の描画、モジュール単位のエラー境界。

```text
アプリの宣言
  ├─ Feature 宣言 ──▶ HTTP Blueprint（モジュール構成 + クラス参照）
  ├─ Decorator    ──▶ @zeltjs/decorator-metadata（クラス内の宣言）
  └─ TypeScript   ──▶ @zeltjs/decorator-metadata/inspect（型・所在・依存）
                            │
        ┌───────────────────┴───────────────────┐
        ▼                                       ▼
  Plugin（OpenAPI / client / Studio / GraphQL） Realize（DI 解決 + 関数合成）
                                                │
                                                ▼
Request → Hono → 対象ルートの単一 Zelt handler → Response → Hono → 呼び出し元
                  親のエラー境界 → 親 middleware → 子のエラー境界 → 子 middleware → controller
                  親の戻り値     ← 子の戻り値    ← 描画した応答
```

停止した別ブランチの `75aed1b5` は回帰ケースの比較資料としてのみ参照する。Hono の応答スロットのリセット、ヘッダーの吸い上げ、操作履歴の二重管理は移植しない。

---

## HTTP Blueprint の設計

### 1. Zelt 全体における Blueprint の原則

Zelt の Blueprint は**アプリケーションの設計情報そのもの**だが、**すべての設計情報を事前に展開・複製した JSON 的なスナップショットではない**。不要な情報を読まずに済むよう、クラス参照を起点に既存の仕組みから必要な情報だけを遅延取得する。

| 設計情報 | 定義元（SSOT） | 取得方法 |
|---|---|---|
| モジュール構成（`path`・直下 `controllers`・`middlewares`・`errorHandlers`・`children`・モジュール識別） | HTTP Feature の宣言（＝HTTP Blueprint） | 必要な getter からオンデマンドに読む |
| Controller 内の宣言（`basePath`・`@Get`/`@Post`（symbol 含む）・`@UseMiddleware`・`@SkipMiddleware`・`@Authorized`） | クラス参照 ＋ [@zeltjs/decorator-metadata](../packages/decorator-metadata/src/index.ts) | クラス参照をキーに必要なときだけ読む（[routing-metadata.lib.ts](../packages/core/src/features/http/routing/routing-metadata.lib.ts)） |
| 引数・戻り値の型、ソース位置、依存関係 | クラス参照 ＋ [@zeltjs/decorator-metadata/inspect](../packages/decorator-metadata/src/inspect/index.ts) | ビルド／解析時に遅延評価する |
| GraphQL の Resolver・Scalar・Schema | クラス参照 ＋ [GraphQL の WeakMap](../packages/graphql/src/runtime/http/graphql.feature.ts) | `getGraphqlControllerMetadata(controller)` で辿る |
| 全 Controller 一覧、完全パス、実効 middleware、エラー境界 | 上記（モジュール構成 ＋ クラスメタデータ）からの導出 | Realize と Plugin が同じ純関数で導出する |

したがって、HTTP Blueprint が持つべき責務は、**クラス単体の metadata からは復元できない「モジュール構成とクラス参照」だけ**に限定する。デコレータから取得できる `basePath`・`routes`・メソッド middleware・skip・authorization を Blueprint 生成時に詰め直さない。

### 2. 現行 `bbac768e` の課題

現行の [HttpStaticCapabilities](../packages/core/src/features/http/http.types.ts) は `getControllers()` と `getMetadata()` の 2 つを持ち、[HttpFeature.blueprint()](../packages/core/src/features/http/http.feature.ts) で両方を事前に再帰計算している。その結果、次の歪みが生じている。

- **情報の重複と再結合**: `getMetadata()` の各要素にも `controller` が入っているのに、[OpenAPI](../packages/openapi/src/generate-openapi.lib.ts) は `getControllers()` と `getMetadata()` をクラス名で突合し、[Studio](../packages/studio-extract/src/plugins/zelt-inspect-entry.ts) は配列添字で突合している。
- **事前展開スナップショットの欠落**: `getMetadata()` はデコレータから展開した文字列メソッドのルートしか持たず、symbol メソッド・モジュール単位の `middlewares`・`errorHandlers`・空モジュールが落ちる。
- **Blueprint 外の裏口と再解釈**: Studio は `blueprint()` 外の `globalMiddlewares()` を直接呼び、Core Realize は [http-children.lib.ts](../packages/core/src/features/http/http-children.lib.ts) でデコレータを再参照したうえで子 Router の登録経路を事後照合している。

### 3. 新しい `HttpStaticCapabilities`（公開契約・破壊的変更）

[createApp](../packages/core/src/app/create-app.lib.ts) が Feature の `blueprint()` を公開する仕組み（`app.http`）は維持する。`HttpStaticCapabilities` 自体を各 HTTP モジュールのオンデマンドな Blueprint に整理し、既存の `getMetadata()` は廃止して導出関数へ一本化する（`Next<T>` 等と合わせて破壊的変更として揃える）。

```ts
export type HttpModuleRef = Pick<HttpMountableFeatureModule, 'blueprint'>;

export type HttpStaticCapabilities = {
  readonly module: HttpModuleRef;
  readonly path: string;
  readonly getControllers: () => readonly ControllerClass[];
  readonly getMiddlewares: () => readonly MiddlewareInput[];
  readonly getErrorHandlers: () => readonly ErrorHandlerClass[];
  readonly getChildren: () => readonly HttpStaticCapabilities[];
};
```

- **直下宣言のみ（SSOT）**: 各 getter はそのモジュール自身に宣言された値だけを返す。`getControllers()` は直下の Controller のみを返し、親が子の Controller を重複保持しない。`root` のような別口プロパティは置かない。
- **オンデマンド取得**: `blueprint()` 呼び出し時には `children` を再帰走査せず、デコレータも読まない。各 getter が呼ばれたときだけ必要な範囲を返す。
- **モジュール識別**: `module` は宣言元のモジュール参照（`http(...)` / `graphql(...)` のインスタンス）を保持する。ランタイム操作（`realize` / `runtimeFeatures`）への依存を Blueprint 型に持ち込まない。
- **コンストラクタ時の検証の扱い**: 現行の [HttpFeature](../packages/core/src/features/http/http.feature.ts) コンストラクタは `collectRoutes()` で `@Controller` デコレータ欠落を即時検査している。不要な事前展開をやめる際、即時検証を維持すべき既存テストがあるかを確認し、宣言時検証と導出時検証の境界を明確にする。

### 4. 宣言から導出・利用までの具体例

```ts
@Controller('/users')
@UseMiddleware(Cache)
class UsersController {
  @Get('/:id')
  @SkipMiddleware(Cache)
  @UseMiddleware(Audit)
  @Authorized(['admin'])
  find(req = request()) {
    return { id: req.pathParam('id') };
  }
}

const users = http({
  path: '/v1',
  controllers: [UsersController],
  middlewares: [Session],
  errorHandlers: [UsersError],
});

const api = http({
  path: '/api',
  children: [users],
  middlewares: [Trace],
  errorHandlers: [RootError],
});

const app = createApp([api]);
```

このとき `app.http`（＝`api.blueprint()`）からオンデマンドに読める構成は次の通り。

- `api` ノード：`module = api`, `path = '/api'`, `getControllers() -> []`, `getMiddlewares() -> [Trace]`, `getErrorHandlers() -> [RootError]`, `getChildren() -> [users.blueprint()]`
- `users` ノード：`module = users`, `path = '/v1'`, `getControllers() -> [UsersController]`, `getMiddlewares() -> [Session]`, `getErrorHandlers() -> [UsersError]`, `getChildren() -> []`
- `UsersController` の詳細（`basePath: '/users'`, `GET /:id -> 'find'`, `@UseMiddleware(Cache/Audit)`, `@SkipMiddleware(Cache)`, `@Authorized(['admin'])`）は Blueprint に複製せず、必要な利用者だけが `UsersController` 参照から [routing-metadata.lib.ts](../packages/core/src/features/http/routing/routing-metadata.lib.ts) 経由で読む。

#### 共通の導出関数（core が提供）

木全体が必要な利用者のために、core は `HttpStaticCapabilities` を入力とする純関数を提供する。導出結果は呼び出し側が使い、Blueprint に書き戻さない。

1. **`collectControllers(blueprint)`**
   - `getControllers()` と `getChildren()` だけを辿り、配下の全 `ControllerClass` を宣言順で列挙する。
   - デコレータも `middlewares` / `errorHandlers` も読まない。[GraphQL](../packages/graphql/src/codegen/plugin.lib.ts) や [GraphQL Drizzle](../packages/graphql-drizzle/src/registration.lib.ts) はこれだけで足りる。
2. **`resolveRoutes(blueprint)`**
   - モジュール木を辿り、各 `ControllerClass` のデコレータメタデータと結合して実効経路 `readonly ResolvedRoute[]` を導出する。

```ts
export type RouteScope = {
  readonly module: HttpModuleRef;
  readonly path: string;
  readonly middlewares: readonly MiddlewareInput[];
  readonly errorHandlers: readonly ErrorHandlerClass[];
};

export type ResolvedRoute = {
  readonly method: HttpMethod;
  readonly path: string;
  readonly fullPath: string;
  readonly controller: ControllerClass;
  readonly basePath: string;
  readonly methodName: string | symbol;
  readonly scopes: readonly [RouteScope, ...RouteScope[]];
  readonly controllerMiddlewares: readonly MiddlewareInput[];
  readonly methodMiddlewares: readonly MiddlewareInput[];
  readonly skippedDefaults: readonly MiddlewareIdentifier[];
  readonly authorization:
    | { readonly kind: 'none' }
    | { readonly kind: 'authenticated'; readonly roles: readonly string[] };
};
```

導出規則：
1. **走査とパス結合**: 親から子へ、各ノードの `getControllers()`、各 controller の `@Get`/`@Post` 等（symbol メソッド含む）、続いて `getChildren()` を配列順に辿る。[joinPath](../packages/core/src/features/http/routing/path-utils.lib.ts) で祖先の `path`、`basePath`、endpoint の `path` を結合する。同じ子を複数の親に付けた場合は親ごとに独立した経路を作る。祖先列で循環を検出し、重複した `(method, fullPath)` は構成エラーにする。
2. **skip 解決**: [現行の skip 規則](../packages/core/src/features/http/middleware/middleware-guard.lib.ts) に沿い、クラス＋メソッドの skip で組み込み既定処理（`skippedDefaults`）・各 module scope・controller の middleware を除外する。メソッド自身の middleware にはメソッドの skip のみ適用する。クラス指定ならそのクラス全体、`.with()` の binding 指定なら同じ参照だけを除外する（現行の binding 照合との差は別テストで明示的に検証する）。
3. **スコープと認可**: 各モジュールの `RouteScope` は middleware や errorHandlers が空でも残す（モジュール所属とエラー境界を保持するため）。認可はメソッド middleware の後、controller 直前に一度だけ実行し、汎用 skip で無効化しない。

上の例で `resolveRoutes(app.http)` から得られる 1 件は `GET /api/v1/users/:id`（`scopes: [apiScope(Trace / RootError), usersScope(Session / UsersError)]`, `controllerMiddlewares: []`（`Cache` 除外）, `methodMiddlewares: [Audit]`, `authorization: { kind: 'authenticated', roles: ['admin'] }`）となる。

#### 各利用者の接続

| 利用者 | Blueprint の読み方 | 解消される現行の問題 |
|---|---|---|
| **Core Realize** | `resolveRoutes(this.blueprint())` から単一 Hono へ 1 ルート 1 handler で登録（`RootError(Trace → UsersError(Session → Audit → admin 認可 → find))`） | デコレータ再走査、子 Router の個別生成、`http-children.lib.ts` の事後照合を廃止 |
| **[GraphQL](../packages/graphql/src/codegen/plugin.lib.ts) / [Drizzle](../packages/graphql-drizzle/src/registration.lib.ts)** | `collectControllers(app.http)` で全 Controller を列挙し、WeakMap メタデータを引く | HTTP ルートや middleware を読まずに完結 |
| **[OpenAPI](../packages/openapi/src/generate-openapi.lib.ts)** | `resolveRoutes(app.http)` の `route.controller` と文字列 `route.methodName` から `/inspect` で型を取得 | `getControllers()` と `getMetadata()` のクラス名突合バグを解消 |
| **[Hono Client](../packages/hono-client/src/plugin.lib.ts)** | [module-selection.lib.ts](../packages/hono-client/src/module-selection.lib.ts) が `route.scopes.some(s => s.module === target)` で選択（空モジュールと未登録は木走査で区別） | 親 prefix を維持したまま既存のモジュール選択契約を保持 |
| **[Studio](../packages/studio-extract/src/plugins/zelt-inspect-entry.ts)** | モジュール木からモジュール単位の `middlewares` / `errorHandlers` を、クラス参照からデコレータ宣言を、`resolveRoutes()` から実効経路を取得 | 添字突合と非公開 `globalMiddlewares()` 裏口を廃止 |

### 5. 子モジュール（`HttpMountableFeatureModule`）と Realize の接続

親の `HttpFeature.realize()` が Blueprint から全ルートを一括合成して単一の Hono に登録するため、子モジュールが独自に Hono Router を作って返す契約は不要になる。

一方で、[GraphqlHttpFeature](../packages/graphql/src/runtime/http/graphql.feature.ts) のように、起動時に prebuilt 検証・resolver 解決・実行状態の紐付けを行う子モジュールがある。そのため `HttpMountableFeatureModule` を次の役割に整理する。

```ts
export type HttpMountableFeatureModule = {
  readonly path: string;
  readonly featureClasses: () => readonly FeatureManagedClass[];
  readonly blueprint: () => HttpStaticCapabilities;
  readonly runtimeFeatures?: () => readonly RuntimeFeature[];
};
```

- HTTP はマウントごとの経路を合成し、`runtimeFeatures()` で実行に必要な機能を列挙する。Runtime が機能の参照を単位に重複を除き、名前空間の構築後・公開前に各 `realize(resolver)` を一度だけ呼ぶ。
- `GraphqlHttpFeature` は `realize(resolver)` で prebuilt 検証・resolver 解決・`executions` 登録を行う。`blueprint()` では毎回 `http(...)` を作り直さず、`module: this`, `path: this.path`, `getControllers: () => [this.controller]` を返す安定した `HttpStaticCapabilities` を返す。`featureClasses()` に含まれる resolver は HTTP controller に混ぜない。
- 子モジュールを単体で `createApp([child])` に渡す場合（`HttpFeature`）は従来通り自身の `realize(resolver)` が動く。

**Blueprint 設計の合格条件**：
- 起動せずに `app.http`（＋ `decorator-metadata`）だけから、例の完全パス・認可・実効 middleware・親子エラー境界を取得できる。
- `users` の `path` を 1 か所変えたとき、OpenAPI / client の生成パスと実実行の到達パスが同時に変わる。
- `users` を別の親にもマウントし、片方の親で `Trace` を外しても他方に影響しない。
- 未認証 401、権限不足 403、admin の `GET /api/v1/users/42` が 200 と `{"id":"42"}` を返す。

---

## 概念と実装の対応

| 概念 | 決定する場所 | 実装と確認方法 |
|---|---|---|
| どの入口に何を適用するか | Blueprint ＋ Decorator metadata | [http.types.ts](../packages/core/src/features/http/http.types.ts) のモジュール構成と [routing-metadata.lib.ts](../packages/core/src/features/http/routing/routing-metadata.lib.ts) から `resolveRoutes()` で一度だけ導出する |
| どう動かすか | Realize | [http.service.ts](../packages/core/src/features/http/http.service.ts) と [route-builder.lib.ts](../packages/core/src/features/http/routing/route-builder.lib.ts) が `ResolvedRoute` から 1 ルート 1 handler の実行関数を合成し Hono に登録する |
| どの入力を渡すか | リクエスト開始時 | [request-injection.lib.ts](../packages/core/src/features/http/request-injection.lib.ts) で Web `Request` と照合済み `params` を受ける。Hono Context を kernel の公開状態にしない |
| 何を返すか | 各関数の戻り値 | controller の戻り値と `HttpReply` を境界で一度だけ Web `Response` に描画する。上流には `HttpExecutionResult` を返し、HTTP 境界で `response` を取り出す。合成中に `c.res`・`c.finalized` を読み書きしない |
| どこで失敗を扱うか | 宣言したモジュールの範囲 | [http-error-handlers.lib.ts](../packages/core/src/features/http/http-error-handlers.lib.ts) で各 middleware と controller の実行関数を `try/catch` で包む。子が辞退したら親へ伝播し、親自身の失敗には子を適用しない。ルート外の 404 / 例外だけを Hono 側の最終処理に残す |

---

## 公開 API と実行モデルの変更案

### 1. `Next<T>` と middleware の関数合成（破壊的変更）

[middleware.types.ts](../packages/core/src/features/http/middleware/middleware.types.ts) の `Next<T>` を `Promise<HttpExecutionResult>` を返す契約に変更する。現行の厳密な `void` / `undefined` 判定は維持する。

```ts
export type HttpExecutionResult =
  | { kind: 'returned'; readonly response: Response; readonly cause?: HttpExecutionResult }
  | { kind: 'thrown'; readonly response: Response; readonly error: unknown };

export type Next<T = void> = [T] extends [void]
  ? [void] extends [T]
    ? () => Promise<HttpExecutionResult>
    : (value: T) => Promise<HttpExecutionResult>
  : (value: T) => Promise<HttpExecutionResult>;

export type MiddlewareOutput = HttpExecutionResult | Response | AnyHttpReply;

export type MiddlewareInstance = {
  use(next: Next): MiddlewareOutput | Promise<MiddlewareOutput>;
};
```

- 通過は `return next()`、短絡は直接 `return response()...`、観測・変換は `const res = await next()` で受け取って返す。
- `next(value)` の値は従来どおり適用したクラスまたは `.with()` の binding 単位に紐付ける。
- `undefined` を通過とみなす互換分岐は設けない。型検査で検出し、型を迂回した実行では該当 middleware を特定できるエラーにする。
- エラーハンドラーの辞退は別の戻り値型（`Response | AnyHttpReply | undefined`）に分け、既存の `undefined` による辞退を維持する。

### 2. `RequestContext` と `HTTPException`

- `requestContext()` と `onError(error, ctx)` は維持し、公開型を Hono の `Context` から切り離す（最小案：`{ readonly request: Request }`）。パスパラメータ等は `request()`、下流応答は `(await next()).response`、登録ごとの値は `middlewareValue()` から得る。生の `Request` 取得と body キャッシュの両立は [body.lib.test.ts](../packages/core/src/features/http/request/injection/body.lib.test.ts) を移行して確認する。
- [defineHttpException](../packages/core/src/kernel/errors/define-http-exception.lib.ts) と `HTTPException` は Zelt 自身のクラスと `HttpStatusCode` 型で定義する。`status`・`message`・`cause`・明示的な `Response`・`getResponse()` の既存利用を棚卸しし、既定の応答生成を一か所に集める。
- [core の入口](../packages/core/src/index.ts) から `hono/http-exception` 等の Hono 再 export を外す。公開型の別名やデフォルト引数からの型漏れも配布物で検査する。

### 3. 既存 middleware と `responseHeaders()` の移行

| 対象 | 移行後に保証する結果 |
|---|---|
| [LoggingMiddleware](../integration/ec-backend/src/entry/middleware/logging.middleware.ts) | `const res = await next()` で下流の `res.response.status` を記録し、本文を消費せず同じ `res` を返す |
| [Transform / Status](../integration/hello-world/src/interceptor.middleware.ts) | 下流の JSON を読んで新しい `HttpReply` を返す。古い `Content-Length`・`ETag`・`Set-Cookie` を暗黙に引き継がない |
| [SessionMiddleware](../packages/auth-session/src/session.middleware.ts) | 捕捉スコープ内で `const res = await ...` を受け取り、保存・削除が成功してから応答へ `Set-Cookie` を append する（既存の別 `Set-Cookie` を保持） |
| [RateLimitMiddleware](../packages/rate-limit/src/rate-limit.middleware.ts) | 成功時は返す応答に残数ヘッダーを付加する。429 は例外から残数と `Retry-After` を含む応答を組み立て、503 と区別する |
| CORS / SecureHeaders | Hono の保守される実装を優先し、現行の設定・skip・404・OPTIONS・拒否応答への適用を比較する。全ルート一律の `app.use('*', ...)` で適用範囲を変えない |

`responseHeaders()` は全利用箇所を分類してから移行する。新しい応答に付ける情報は `response()` builder へ、既存応答へのヘッダー／Cookie 付加は対象の `Response` を受け取る明示的な処理（変更不能な `Headers` では未消費の body と status を保った新しい `Response` を返す、消費済み本文を再利用しない）へ移す。未移行の用途が残る段階では削除しない。

---

## 実装順と各段階の合格条件

1. **基準を固定する（Hono 更新）**
   - [pnpm-workspace.yaml](../pnpm-workspace.yaml) の Hono 更新だけを独立して行い、採用版を正確に固定する。
   - 更新前後で既存 HTTP・adapter・生成物テストを比較し、差分の原因を記録する。
2. **HTTP Blueprint と導出関数を確立する**
   - 新 `HttpStaticCapabilities`、`collectControllers()`、`resolveRoutes()`、`HttpMountableFeatureModule.runtimeFeatures` を実装する。
   - 親子・同一 controller の複数マウント・同 prefix 兄弟・GraphQL 子モジュール・skip・ワイルドカードを同じ fixture で検証し、起動なしで得た導出結果と認可・適用順が一致することを確認する。
3. **Realize を単一 handler 合成へ切り替える**
   - 親ログ → 子認証 → controller → 子エラー境界を含む一経路を単一 handler として Hono に登録する。
   - 401 短絡で controller 未実行、子エラー応答を親から観測可能、未処理例外・二重 `next()`・終了後 `next()` の検出、単独ルートとワイルドカード併存時の一致を確認する。旧実行系との恒久的な二重運用はしない。
4. **公開型と全利用側を切り替える**
   - `Next<T>`・`RequestContext`・`HTTPException`・`responseHeaders` と、`openapi`・`hono-client`・`graphql`・`graphql-drizzle`・`studio-extract`・`auth-session`・`rate-limit`・`examples`・`integration`・日英ドキュメントを同時に移行する。
   - sync / async 並行リクエストでの値・options 分離、[http-bootstrap.lib.ts](../packages/core/src/features/http/http-bootstrap.lib.ts) の after-response と `waitUntil` が正常時・例外時とも外側完了後に一度だけ動くことを確認する。
5. **連携境界と配布物を検証する**
   - 下記「未決事項」を実測で解決し、配布物の `.d.ts` から Hono 型に到達しないことを検査する。既存のオブジェクト同一性テストは利用者が観測する結果と失敗に置き換える。

### 検証コマンド

- 各段階：`pnpm test`、`pnpm run typecheck`
- 配布・契約：`pnpm run verify-dist`、`pnpm run verify-dist:runtime-contracts`、`pnpm run test:runtime-contracts`
- 統合・生成物：`pnpm run test:integration`、`pnpm run verify-generated:openapi`、`pnpm run verify-generated:studio-snapshot`
- Node 以外の対応環境（Bun / Workers / Lambda / txiki 等）は実行した範囲と未実行の範囲を記録する。

### 旧ブランチの失敗を再判定する回帰ケース

| 入力と操作 | 合格条件 |
|---|---|
| 下流が session Cookie・`ETag`・`Content-Length` を返し、上流が新しい 403 JSON を返す | 403 と新しい本文のみを採用。古い 3 ヘッダーは残らず、外側の CORS は有効。単独ルートとワイルドカード併存時で同一結果 |
| 下流の本文を読み、新しい応答に Cookie を付ける | 新しい本文と Cookie を返す。元の body を再利用せず 500 にならない |
| エラーハンドラーが辞退し、次が 404 を返す | 辞退した処理の status やヘッダーが混じらず、親のログから 404 が見える |
| 不正なヘッダー付き stream を返す | 開始前に失敗するか、開始済みなら終了が観測できる。正常配信と切断も確認 |
| `/v@2/:id`、`/a\|b/:id`、`/x\|y/*` | Blueprint が受理するなら該当経路だけに一致し params と認可が一致。サポート外なら定義時に理由を示す |

---

## 実装時の判断と検証結果

- **Hono の版**　4.13.16 と 4.13.28 で変更前のテストを比較し、いずれも 2,699 件成功、2 件スキップ。4.13.28 に固定した。HEAD の本文の破棄は Hono が担当する。
- **パス**　4.13.28 の既定ルーターでは `/a|b/:id` が `/b/42` にも一致し、`/v@2/:id` が意図どおり一致しなかった。リテラルの `@` または `|` を含むルートがある場合だけ、同じ Hono アプリのルーターに TrieRouter を指定する。
- **検証のタイミング**　直下の `@Controller` 欠落は宣言時に検出する。循環と重複経路は木の走査時に検出する。GraphQL の prebuilt 検証などの起動処理は経路導出に成功した後で実行する。
- **Hono 連携**　Hono のミドルウェアを使う範囲は組み込みの CORS と SecureHeaders に限定する。CORS はプリフライト応答とオリジンの判定、SecureHeaders は確定した応答へのヘッダー設定を担当する。どちらも Hono の Context を上書きしない。任意の Hono ミドルウェアの応答継承規則と Zelt の差し替え規則は両立しないため、汎用アダプターは公開しない。[移行例](../website/i18n/ja/docusaurus-plugin-content-docs/current/middleware.md#response-and-hono) のようにアプリ側の処理は Zelt の戻り値で表現する。
- **応答の寿命**　`withResponseHeaders(res, headers => headers.append('Set-Cookie', cookie))` は未読の本文を共有する。差し替え時と例外時には採用しなかった未読の本文をキャンセルする。本文を読んだ場合は `response()` で新しい応答を作る。ストリーム開始前にヘッダーを適用する。回帰ケースは [http-contract.test.ts](../packages/core/src/features/http/http-contract.test.ts) に置いた。
- **エラー処理**　各 middleware と controller に所属モジュールから親へのエラー境界を設ける。例外由来の結果は `thrown`、通常の結果は `returned`。ヘッダー変更時には結果を維持する。新しい応答に差し替えるときは `.cause(result)` でのみ元の結果を引き継ぐ。トランザクションは現在の結果が `thrown` のときにロールバックする。
- **生成物の範囲**　OpenAPI とクライアントのパスは実効経路から、型は文字列メソッドの宣言から得る。任意のミドルウェアによる変換は推論しない。`/interceptors/status` は変換のテストなので、実行時の 400 とオブジェクト、生成時の 200 と文字列をそれぞれ維持する。公開契約に含めるステータスや本文はコントローラーが `HttpReply` で返す。

---

## 判断の根拠と検証の限界

- 基準版の Hono 4.13.16 は [TrieRouter の修正（4.13.27）](https://github.com/honojs/hono/security/advisories/GHSA-4g8q-x826-x59j) と [HEAD 処理の修正（4.13.28）](https://github.com/honojs/hono/security/advisories/GHSA-mw99-gmf7-9h45) の対象範囲にある（Zelt での実影響は未確定）。Hono アプリケーションを残すことで、HEAD 処理を含む上流修正を取り込める。
- 旧試作（Hono 4.13.16・インメモリ）では、単一合成 handler による短絡・変換・エラー処理・100 件並行実行を確認した。また、共有した `c.res` を先に確定すると単独ルートとワイルドカード併存時で結果が変わることも実測した。Hono 更新後に同条件を再検証する。
- 旧試作は Zelt の DI・全 adapter・stream 終了を含む統合検証には相当しない。特殊文字パスの少数例だけでは Router の差し替えを決めない。
