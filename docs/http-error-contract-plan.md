# HTTP の応答・エラー契約を Blueprint（SSOT）に集約する設計

基準は `main`（PR #428 マージ後の `793cb4bd`）。以下の「現行」は変更前を指す。
判断基準は [ZeltJS の設計ポリシー](zeltjs-design-philosophy.md)・[全体像](../website/i18n/ja/docusaurus-plugin-content-docs/current/big-picture.md)・[HTTP の公開契約と Hono の実行境界を分ける計画](http-hono-contract-plan.md) に置く。

---

## 前提：Blueprint が全て。フレームワークは使い方を制限せず、事実を忠実に表す

ZeltJS の中核は、**アプリケーションの定義（Blueprint / SSOT）と実体化（Realize）の分離**にある。

```text
利用者が書く普通の TypeScript コード（宣言＋本文）
                │
                ▼
         Blueprint（設計図 / SSOT・起動せずに読める）
         ├─ Feature 宣言（app.http = HttpBlueprint：モジュール木とクラス参照）
         ├─ デコレータ（@zeltjs/decorator-metadata：ルート・Middleware・Skip・認可）
         ├─ 型・AST（@zeltjs/decorator-metadata/inspect：引数・戻り値・所在・依存）
         └─ 共通導出（resolveRoutes(app.http)）
                │
      ┌─────────┴──────────┬──────────────┬──────────────┬──────────────┐
      ▼                    ▼              ▼              ▼              ▼
   Realize            Hono Client      OpenAPI        Studio       検証 Plugin
 （実行環境）         （型生成）     （仕様生成）    （可視化）   （規約チェック）
```

この構造において、フレームワーク本体の責務とアプリ側の責務を明確に分ける。

- **フレームワーク（Zelt 本体）は、現実的な TypeScript / Web の書き方を制限しない**：
  - Controller・Middleware・ErrorHandler のいずれでも、生の Web `Response`（外部認証ライブラリへの委譲・プロキシ等）や型が `unknown` な応答を普通に書ける。
  - npm ライブラリやアプリコードは普通に `Error` や `HTTPException` などを `throw` する（構造化 Error だけを強制しない）。
- **Blueprint は「書かれた事実」を隠さず、歪めず、そのまま表す**：
  - 型が確定している応答（`HttpReply`・素の 200 JSON）は確定した契約として表す。
  - 型が確定しない応答（生 `Response`・`unknown`・`HTTPException` の素通し）は、禁止したり黙って消したりせず、**「型不明（unknown）な応答がこのルート・この発生元に存在する」** という事実としてそのまま表す。
  - `throw` される例外は、それを受け止める **ErrorHandler 連鎖** の型として表す。
- **厳格さの強制は、Blueprint を使う側（アプリ・モジュール単位）が選ぶ**：
  - 普通に使うアプリは生 `Response` も `unknown` も `throw` も `HTTPException` もそのまま動く。
  - 「このモジュール（例：業務 API）ではエラー形式を完全に統一し、型不明な応答を 0 件にする」と決めたアプリだけが、Blueprint（または Blueprint から生成した型 / OpenAPI strict）を使ってビルドエラーとして確定できる。

すべての論点は次の 2 つに集約される。

1. **Blueprint にどう反映するか** — 実行時に起き得る応答・エラー（確定型も unknown も含む）が、宣言と型（Blueprint）から漏れなく読めるか。
2. **Blueprint の情報で足りるか／どう使うか** — その Blueprint だけで、Realize・Hono Client・OpenAPI・Studio・検証 Plugin のすべてが同じ根拠から動くか。

---

## 論点 1：Blueprint にどう反映するか

PR #428 により、「どのルートにどのモジュール・Middleware・ErrorHandler・認可が適用されるか」は [resolveRoutes()](../packages/core/src/features/http/routing/resolve-routes.lib.ts) として Blueprint に集約された。

残っている問題は、**「各ルートから実際に返り得る応答（確定型と unknown の両方）」が Blueprint と実行の間で食い違っている箇所**にある。

### 1. 生 `Response` や `unknown` な応答を普通に書けるようにし、Blueprint に正直に反映する

- **現行の問題**：
  - [render-http-reply.lib.ts](../packages/core/src/features/http/response/render-http-reply.lib.ts) が Controller からの生 `Response` 返却を実行時 `TypeError` で禁止している（Middleware / ErrorHandler では許可されているのに、Controller でプロキシや外部ハンドラー委譲が書けない）。
  - また、生 `Response` や `unknown` 応答があるとき、[func2hono.types.ts](../packages/hono-client/src/func2hono.types.ts) は `Exclude<T, ReplyData | Response>` で **黙って消し**、[generate-openapi.lib.ts](../packages/openapi/src/generate-openapi.lib.ts) は **200 JSON のオブジェクトとして誤変換** してしまう。
- **採用する設計**：
  - **Controller でも生の `Response` をそのまま返せるように制限を解除する**（未完成の `ResponseBuilder` のみ引き続きエラー）。`unknown` も含めて実行時禁止にしない。
  - **Blueprint への反映**：
    - `HttpReply<Body, Status, Format>` / 素の 200 JSON → 確定した契約 `{ status, format, body }` として読める。
    - `Response` / `HttpReply<unknown, HttpStatusCode>` / `unknown` → **「不透明（unknown）な応答がこの発生元（Controller / Middleware / ErrorHandler）にある」** ことが戻り値型からそのまま読める。

### 2. 公式 Middleware（`@Authorized`・`JwtMiddleware`・`RateLimitMiddleware`）は `throw` せず型付き `HttpReply` で直接返す

- **現行の問題**：
  - [JwtMiddleware](../packages/auth-jwt/src/jwt.middleware.ts)（401）と [RateLimitMiddleware](../packages/rate-limit/src/rate-limit.middleware.ts)（429 / 503）が `throw new HTTPException(...)` しているため、`use()` の戻り値型が `Promise<HttpExecutionResult>` になり、401 / 429 / 503 が Blueprint から完全に欠落している。
  - `@Authorized` の 401 / 403 も広義の公式 Middleware であるにもかかわらず、[route-builder.lib.ts](../packages/core/src/features/http/routing/route-builder.lib.ts) の中に `authorize()` として `Response.json(...)` が特別に直書きされており、Middleware の仕組みから浮いている。
- **採用する設計**：
  - **`@Authorized`・`JwtMiddleware`・`RateLimitMiddleware` はすべて同じ「公式 Middleware」として、`throw` を噛ませず型付き `HttpReply`（`response().status(...).json(...)`）を直接返す**。
    - `@Authorized()`（ロール指定なし）→ 401 `HttpReply` を返す公式 Middleware、`@Authorized(['admin'])`（ロール指定あり）→ 401 / 403 `HttpReply` を返す公式 Middleware として [resolveRoutes()](../packages/core/src/features/http/routing/resolve-routes.lib.ts) がルート末尾（メソッド Middleware の後・`@SkipMiddleware` 対象外）に積む。`route-builder.lib.ts` の特別分岐 `authorize()` を廃止する（宣言情報としての `ResolvedRoute.authorization` と `@Authorized` デコレータメタデータは維持）。
    - `JwtMiddleware` → 401 `HttpReply`、`RateLimitMiddleware` → 429 / 503 `HttpReply` を直接返す。
  - これにより、Realize・`hono-client`・`openapi` のいずれも `@Authorized` 用の特別分岐を持たず、**「適用 Middleware 群の `use()` 戻り値型」という 1 本の仕組み**で `@Authorized`・`JwtMiddleware`・`RateLimitMiddleware`・アプリ独自 Middleware のすべてを統一的に扱える。
  - 独自フォーマットを使いたいアプリは `JwtService` / `RateLimitService` や `currentUser()` / `currentRoles()` を使って自前の Middleware を書ける。

### 3. npm ライブラリを含む任意の `throw` と `ErrorHandler` 連鎖を Blueprint に反映する

- **現実の前提**：
  - ORM・SDK・外部 npm ライブラリは普通に任意の `Error` を `throw` する。アプリコードがトランザクション中断等で `Error` や `HTTPException` を `throw` することもある。
  - `request(Schema)` の `await req.body()` も、本文パース・バリデーション失敗時に `ValidationFailedException` / `BadRequestException` / `UnsupportedMediaTypeException` を `throw` する。
- **採用する設計（`ErrorHandler` 連鎖を例外契約の境界にする）**：
  - 任意の `throw` は、必ずそのルートに適用される **ErrorHandler 連鎖（`scopes[].errorHandlers` を内→外に辿り、末尾にフォールバック `DefaultErrorHandler`）** で受け止められる。
  - **フォールバック `DefaultErrorHandler` の規則を Realize（[http.service.ts](../packages/core/src/features/http/http.service.ts)）だけの後付けにせず、Blueprint 導出と共有する**。
  - **`DefaultErrorHandler.onError()` の戻り値型を `HttpReply<InternalErrorBody, 500, 'json'> | Response` とする**：
    - `500 InternalErrorBody` は型付き `HttpReply` で返し、`if (err instanceof HTTPException) return err.getResponse()` の救済パスがあることを **`Response`（＝`HTTPException` 由来の unknown 応答あり）として型に正直に表す**。
    - 普通に使うアプリでは `HTTPException` も npm ライブラリの `throw` もそのまま動く。
    - **例外経路を完全に閉じたいモジュール**では、終端の `AppErrorHandler`（戻り値型に `undefined` も `Response` も含まない）を置けば、npm ライブラリを含むあらゆる `throw` を自前形式の `HttpReply` で受け止め、`DefaultErrorHandler` へ落ちないことが Blueprint の型から確定する。

### 4. 組み込みエラー型の SSOT 化（ハードコードの廃止）

- 組み込みエラーの既定型（`ValidationErrorBody`, `BadRequestErrorBody`, `UnsupportedMediaTypeErrorBody`, `UnauthorizedErrorBody`, `ForbiddenErrorBody`, `InternalErrorBody`）を [error.types.ts](../packages/core/src/features/http/error/error.types.ts) に一本化する。
- `hono-client` と `openapi` に個別にハードコードされている `ValidationErrorBody` の前提を廃止し、以下を Blueprint と一致させる：
  - `@Authorized` の 401 / 403 → 公式 Middleware として適用 Middleware 群に含まれるため、特別な分岐なしで自動的に契約へ載る。
  - `request(Schema)` の 400（`ValidationFailed` / `BadRequest`）・415（`UnsupportedMediaType`）→ `throw` されて ErrorHandler 連鎖を通るため、**`DefaultErrorHandler` に到達するルートにのみ既定型を載せ、終端 `AppErrorHandler` があるルートでは `AppErrorHandler` の戻り値型だけを正本にする**。

---

## 論点 2：Blueprint の情報で足りるか／どう使うか

### 1. 現行の Blueprint 構造で足りるか？

結論：**[HttpBlueprint](../packages/core/src/features/http/http.types.ts) のインターフェース自体は増やす必要がない。** モジュール構成とクラス参照はすでに揃っている。

| 知りたいこと | Blueprint 上の定義元 | 足りるか |
|---|---|---|
| 各ルートのパス・HTTP メソッド・Controller・メソッド名 | `resolveRoutes(app.http)` | **足りる** |
| 実効適用される Middleware（`@SkipMiddleware` 適用済み・親→子→クラス→メソッド順、`@Authorized` 公式 Middleware 含む） | `resolveRoutes(app.http)` の `scopes[].middlewares`・`controllerMiddlewares`・`methodMiddlewares` | **足りる** |
| 実効適用される ErrorHandler（子→親順＋フォールバック） | `resolveRoutes(app.http)` の `scopes[].errorHandlers` ＋ 共通フォールバック規則 | **フォールバック規則の共有で足りる** |
| `@Authorized` のロール要件宣言 | `resolveRoutes(app.http)` の `authorization` | **足りる**（応答契約自体は公式 Middleware として統一） |
| `request(Schema)` の有無（→ 既定 400 / 415） | Controller クラス参照 ＋ TS 型 / AST | **足りる** |
| Controller / Middleware / ErrorHandler が返す確定型と unknown 応答（生 `Response` / `unknown` 等）の有無 | 各クラス参照 ＋ TS 型（`inspect` / `import type`） | **論点 1 の反映で足りる** |
| どの ErrorHandler で連鎖が閉じるか（終端か辞退し得るか） | 各 ErrorHandler の `onError()` 戻り値型に `undefined` が含まれるか | **規約のもとで TS 型だけで判定でき、足りる**（辞退は `undefined` 返却で表現し、`onError()` からの意図的な再送出は Blueprint 静的契約の推論対象外） |

### 2. Blueprint から 1 ルートの応答集合を導出する共通規則

Realize の [composeRoute](../packages/core/src/features/http/routing/route-builder.lib.ts) と 1 対 1 に対応する規則で、各ルート `R` の応答集合（確定型＋unknown 応答）を導出する。

```text
ルート R の応答集合 =
    Controller[R.methodName] の戻り値型
      （HttpReply / 素の 200 JSON → 確定型、Response / unknown → unknown 応答）
  ∪ 適用 Middleware 群（scopes[].middlewares + controllerMiddlewares + methodMiddlewares、
    @Authorized の公式 Middleware を含む）の use() 戻り値型から HttpExecutionResult を除いたもの
      （HttpReply → 確定型、Response / unknown → unknown 応答）
  ∪ 有効 ErrorHandler 連鎖（scopes[].errorHandlers を内→外に辿り、
    最初に「戻り値型に undefined を含まない終端 ErrorHandler」に当たるまで。
    終端がなければ末尾に DefaultErrorHandler を置く）の
    onError() 戻り値型から undefined を除いたもの
      （HttpReply → 確定型、Response / unknown → unknown 応答）
  ∪ （DefaultErrorHandler に到達し、かつ request(Schema) を使うルートのみ）
      400 ValidationErrorBody | 400 BadRequestErrorBody | 415 UnsupportedMediaTypeErrorBody
```

### 3. 各利用者は Blueprint をどう使うか

| 利用者 | Blueprint の使い方 | 改善される点 |
|---|---|---|
| **Realize（`@zeltjs/core`）** | `resolveRoutes(this)` と同じ境界規則でルート・Middleware（`@Authorized` 公式 Middleware 含む）・ErrorHandler・フォールバックを組み立てる | Controller の生 `Response` 禁止を解除。`route-builder.lib.ts` の `@Authorized` 特別分岐を廃止。フォールバック規則を Blueprint と共有 |
| **型付きクライアント（`@zeltjs/hono-client`）** | [module-selection.lib.ts](../packages/hono-client/src/generator/module-selection.lib.ts) で `scopes`・`middlewares`・`errorHandlers` を保持し、[emit.lib.ts](../packages/hono-client/src/generator/emit.lib.ts) で Controller・Middleware・ErrorHandler を `import type` して `Route` 型を合成する（[portable](../packages/hono-client/src/generator/portable-app-type-emitter.service.ts) も同様） | ・Middleware（`@Authorized` 含む）/ ErrorHandler / 入力エラーが特別分岐なしでクライアント型に載る<br>・生 `Response` や `unknown` は `Exclude` で消さず「型不明応答（発生元・パス付き）」として型に残す<br>・`honoClientPlugin({ module })` でプロキシ用モジュールと厳格 API モジュールを分離できる |
| **OpenAPI（`@zeltjs/openapi`）** | [generate-openapi.lib.ts](../packages/openapi/src/generate-openapi.lib.ts) で同じ `resolveRoutes(app.http)` と合成規則を `inspect` 解析して `responses` を出力する。同一ステータスは `oneOf` でマージし、`ValidationErrorBody` ハードコードを廃止する | ・同一ステータスの後勝ち上書きを解消<br>・生 `Response` / `unknown` を 200 JSON と誤変換せず汎用応答として出力し、`strict` オプション時のみエラーにできる |
| **Zelt Studio（`@zeltjs/studio-extract`）** | 既存の `resolveRoutes()` ＋ `inspect` から、各ルートの実効 Middleware / ErrorHandler と応答（確定型・unknown）を同じ根拠で参照できる | 実行時・Client・OpenAPI と同じ構造を可視化できる |
| **アプリ独自の検証（Plugin / 型チェック）** | アプリ側が `zelt build` の Plugin（`loadStaticApp()` → `resolveRoutes(app.http)` ＋ `inspect`）または生成された `AppType`（`UnknownResponses` / `ErrorResponses`）で独自ルールを検証する | **Zelt 本体は書ける自由を奪わないまま**、必要なアプリ・必要なモジュールだけ「unknown 応答 0 件」「全エラーが統一スキーマ準拠」をビルドエラーで保証できる |

### 4. Blueprint で表現できる範囲と境界線

- **下流本文を動的に書き換える汎用変換 Middleware**：変換後に返す `HttpReply` / `Response` の型として Blueprint に載るが、下流の任意型に対する動的変換推論はしない（[http-hono-contract-plan.md](http-hono-contract-plan.md) と一貫）。
- **`ErrorHandler.onError()` からの条件付き再送出（`throw`）**：`ErrorHandler` の辞退は `undefined` 返却で表現する。TypeScript の戻り値型には条件付きの `throw` が現れないため、`onError()` からの意図的な再送出は予期せぬ例外と同じく Blueprint 静的契約の推論対象外とする（無条件 `never` のみ型から判定できるため後続ハンドラーをスキップする）。
- **確定応答と不透明応答（`Response` / `unknown`）が共存するときの出力方針**：
  - **既定（非 `strict`）**：既知の確定応答をすべて出力したうえで、不透明応答が存在する事実を **警告（warn）付きで出力** する（OpenAPI ではステータス不明な不透明応答を `default` に出力し、`default` が既知ステータスを覆わない旨を含めて警告する。Hono Client でも既知応答と `UnknownResponses<AppType>` を出力しつつ警告する）。
  - **`strict: true`**：不透明応答（生 `Response`・戻り値全体 `unknown`・ステータス不明 `HttpReply`・本文 `unknown` の `HttpReply`）が 1 件でもあれば、ルートと発生元を示して **エラーで生成を停止** する（OpenAPI・Hono Client 共通）。完全な契約閉包を求めるモジュールでは `strict: true` と終端 `ErrorHandler` を併用する。
- **ルート外 404（未登録パス）**：ルート単位の Blueprint 契約の外側にある（実行時の形式カスタマイズは別タスクで検討）。
- **GraphQL**：HTTP ステータス＋REST JSON ではなく GraphQL の `{ data, errors: [{ message, extensions: { code } }] }` の契約であり、REST / `hono-client` には混ぜない（[handler.lib.ts](../packages/graphql/src/runtime/http/handler.lib.ts) 外のエラーコード欠落は別タスク）。

---

## 実装するとどうなるべきか

### 1. 自由に書くアプリ（プロキシ・生 `Response`・`unknown`・npm ライブラリの `throw`・`HTTPException`）

- Controller / Middleware / ErrorHandler のどこでも、外部ハンドラー委譲（例：`return auth.handler(c.request)`）やプロキシの生 `Response`、動的 `unknown` 応答がそのまま動く。
- npm ライブラリや業務コードが `Error` や `HTTPException` を `throw` しても、既定の `DefaultErrorHandler` がそのまま受け止めて動く。
- Blueprint には「確定した型」と「`unknown` 応答がある箇所」の両方が嘘なく反映され、Client や OpenAPI が壊れたり黙って消したりしない。

### 2. エラー形式を統一したいモジュール（厳格さを選ぶアプリ）

```ts
// 業務 API モジュール：終端 AppErrorHandler で npm ライブラリを含むあらゆる throw を自前形式で閉じる
@ErrorHandler
export class AppErrorHandler implements ErrorHandlerInstance {
  onError(err: Error) {
    if (err instanceof ValidationFailedException) {
      return response().status(400).json({ code: 'INVALID_INPUT', issues: err.context.issues });
    }
    if (err instanceof BadRequestException) {
      return response().status(400).json({ code: 'BAD_REQUEST', message: err.message });
    }
    if (err instanceof UnsupportedMediaTypeException) {
      return response().status(415).json({ code: 'UNSUPPORTED_MEDIA_TYPE', message: err.message });
    }
    return response().status(500).json({ code: 'INTERNAL_ERROR', message: 'Internal server error' });
  }
}

const api = http({
  path: '/api',
  controllers: [OrderController],   // @Authorized(['member']) は 401/403 の HttpReply を直接返す
  middlewares: [JwtMiddleware, RateLimitMiddleware.with({ limit: 60, windowSec: 60, key: 'ip' })],
  errorHandlers: [AppErrorHandler],
});

// 外部認証プロキシ等、生 Response を返す別モジュールとも同じアプリ内で共存できる
const authProxy = http({
  path: '/auth',
  controllers: [AuthProxyController], // 生 Response をそのまま返せる
});

export const app = createApp([http({ children: [api, authProxy] })]);
```

このとき同じ Blueprint から：
- `api` モジュールのクライアント型・OpenAPI には、`OrderController`・`JwtMiddleware`（401）・`RateLimitMiddleware`（429/503）・`@Authorized`（401/403）・`AppErrorHandler`（400/415/500）の型だけが過不足なく載り、`DefaultErrorHandler` の既定型（および `HTTPException` 由来の `unknown`）は混ざらない。
- もし `api` 内のどこかに生 `Response` や統一外エラーが紛れ込めば、アプリ側の検証（Plugin または `AppType` の型テスト）がビルドエラーで即座に検知する。
- 一方 `authProxy` モジュールは自由に生 `Response` を返し続けられる。

---

## 合意済みの設計判断

1. **Controller の生 `Response` / `unknown` 返却**：実行時禁止を撤廃し、Controller でも生の `Response` や `unknown` を普通に返せるようにする（Blueprint には `unknown` 応答として反映）。
2. **`DefaultErrorHandler` の `HTTPException` 救済**：`DefaultErrorHandler.onError()` の戻り値型を `HttpReply<InternalErrorBody, 500, 'json'> | Response` とし、`HTTPException` 救済がある事実を型へ正直に表す。
3. **公式 Middleware（`@Authorized`・`JwtMiddleware`・`RateLimitMiddleware`）**：すべて同じ「公式 Middleware」として扱い、`throw` を噛ませず型付き `HttpReply` を直接返す。`@Authorized` も `route-builder.lib.ts` の特別分岐をやめ、`resolveRoutes()` が積む公式 Middleware として統一する。

---

## 段階的な実装順と合格条件

1. **Step 1：Core の実行境界と Blueprint 根拠を揃える**
   - [render-http-reply.lib.ts](../packages/core/src/features/http/response/render-http-reply.lib.ts) の Controller 生 `Response` 禁止を解除し、生 `Response` をそのまま返すようにする。
   - [error.types.ts](../packages/core/src/features/http/error/error.types.ts) に組み込みエラー型（`ValidationErrorBody`, `BadRequestErrorBody`, `UnsupportedMediaTypeErrorBody`, `UnauthorizedErrorBody`, `ForbiddenErrorBody`, `InternalErrorBody`）を集約する。
   - `@Authorized` の 401/403 処理を `route-builder.lib.ts` の特別分岐 `authorize()` から公式 Middleware（401 のみ／401・403 の型付き `HttpReply` 返却）へ移し、`resolveRoutes()` でルート末尾（`@SkipMiddleware` 対象外）に積む。
   - [DefaultErrorHandler](../packages/core/src/features/http/error/default.error-handler.ts) の戻り値を `HttpReply<InternalErrorBody, 500, 'json'> | Response` とし、フォールバック規則を Realize と Blueprint 導出で共有する。
   - **合格条件**：Controller で生 `Response` や `unknown` を返して動作すること、既存テスト・配布契約が通ること、終端 `AppErrorHandler` を置いたモジュールで `request()`・未処理例外がすべて自前形式へ閉じられること。
2. **Step 2：公式 Middleware（`auth-jwt` / `rate-limit`）を `HttpReply` 直接返却へ移行する**
   - [JwtMiddleware](../packages/auth-jwt/src/jwt.middleware.ts)（401）と [RateLimitMiddleware](../packages/rate-limit/src/rate-limit.middleware.ts)（429 / 503）を `throw` から型付き `HttpReply` 返却へ変更する。
   - **合格条件**：既存のステータス・ヘッダー（`WWW-Authenticate`, `Retry-After`, `X-RateLimit-*`）・JSON ボディ・テストを維持したまま、`use()` の戻り値型に 401 / 429 / 503 の `HttpReply` が現れる。
3. **Step 3：`@zeltjs/hono-client` が Blueprint の全応答（確定型＋unknown）を使うようにする**
   - `resolveRoutes()` の `scopes`・`middlewares`（`@Authorized` 公式 Middleware 含む）・`errorHandlers` を反映（通常・portable 両対応）。
   - 生 `Response` や `unknown` を `Exclude` で消さず、`UnknownResponses<AppType>` / `ErrorResponses<AppType>` で抽出可能にする。
   - **合格条件**：
     - 生 `Response` や `DefaultErrorHandler` を使う通常アプリでも生成・型チェックが壊れない。
     - Controller・Middleware（`JwtMiddleware` / `RateLimitMiddleware` 含む）・`@Authorized`・ErrorHandler・組み込みエラーが `AppType` に網羅される。
     - 終端 `AppErrorHandler` があるルートに `DefaultErrorHandler` の既定型（および `HTTPException` 由来 `unknown`）が混ざらない。
     - 生 `Response` の混入とエラー形式違反を型チェックで検出できる。
4. **Step 4：`@zeltjs/openapi` が同じ Blueprint 規則を使うようにする**
   - `resolveRoutes()` から同じ合成規則で出力し、同一ステータスを `oneOf` で統合、`ValidationErrorBody` ハードコードを廃止。
   - 生 `Response` / `unknown` を 200 JSON と誤変換せず汎用応答として出力し、`strict` オプション時のみエラーにする。
   - **合格条件**：同一アプリで `hono-client` と `openapi.json` のステータス集合・エラー構造が一致する。
5. **Step 5：統合検証・ドキュメント更新・後片付け**
   - `integration/` に「通常利用（生 `Response` / `throw` 共存）」と「厳格モジュール（終端 `AppErrorHandler` ＋ Blueprint 検証でエラー統一を保証）」の両ケースの E2E・型・ビルド検証を追加。
   - 日英ドキュメントを更新し、旧案の Open PR（#415, #416, #418, #419, #421）を整理する。
