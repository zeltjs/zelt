---
---

# Hono Client

Zeltは、Honoの `hc` client向けに型安全なclient型(`AppType`)を生成します — IDEの自動補完付きで、完全に型安全なAPI呼び出しを実現します。

## 概要 {#overview}

`@zeltjs/hono-client` パッケージは、controllerのシグネチャから `AppType` を生成します。この型はHonoの `hc` clientと統合し、以下を提供します:

- リクエストパラメータとレスポンスボディの完全なTypeScript推論
- APIエンドポイントのIDE自動補完
- API呼び出しのコンパイル時型チェック

## インストール {#installation}

```bash
pnpm add @zeltjs/hono-client
```

## 設定(CLI Plugin) {#configuration-cli-plugin}

`zelt.config.ts` に `honoClientPlugin` を追加します:

```typescript
declare function defineConfig(config: {
  entry: string;
  plugins?: any[];
}): any;
declare function honoClientPlugin(options?: {
  entry?: string;
  outDir?: string;
  output?: string;
}): any;
// ---cut---
export default defineConfig({
  entry: './dist/app.js',
  plugins: [
    honoClientPlugin({
      outDir: './generated',
      output: 'app-type.ts',
    }),
  ],
});
```

### Pluginオプション {#plugin-options}

| オプション | 型 | デフォルト | 説明 |
|--------|------|---------|-------------|
| `entry` | `string` | config.entry | ビルド済みアプリモジュールへのパス |
| `outDir` | `string` | `'./generated'` | 出力ディレクトリ |
| `output` | `string` | `'app-type.ts'` | 出力ファイル名 |
| `module` | `HttpMountableFeatureModule` | app 内のすべての controller | この http module の controller だけを生成する |
| `portable` | `boolean` | `false` | `distDir` への import の代わりに、型を解決済みの自己完結型ファイルを出力する |
| `strict` | `boolean` | `false` | 型不明の応答（生 `Response` や `unknown` 等）がある場合にエラーで生成を停止する（`false` のときは警告付きで出力する） |
| `onWarn` | `(message: string) => void` | CLI 警告出力 | 型不明の応答を検出した際の警告コールバック |
| `allowExternalImports` | `readonly string[]` | `['hono']` | `portable: true` の出力に `import(...)` として残すことを許可する追加の外部パッケージ名(`hono` は常に許可) |

### 特定の module だけを生成する {#generating-a-single-module}

`graphql()` が mount する endpoint のように、ソースから import できない controller があると生成が止まります。client から呼ぶ controller を別の `http()` module にまとめ、`module` に渡してください。route の path には、mount 先の module の prefix がそのまま付きます。controller は、どの module を通って mount されたかで選びます。同じ controller クラスや同じクラス名を使う別の module のルートは含まれません。同じ module を複数の場所に mount した場合は、それぞれの mount のルートを生成します。

```typescript
import { defineConfig } from '@zeltjs/cli';
import { Controller, createApp, Get, http } from '@zeltjs/core';
import { graphql } from '@zeltjs/graphql';
import { honoClientPlugin } from '@zeltjs/hono-client';

@Controller('/users')
export class UserController {
  @Get('/')
  list() {
    return [{ id: '1' }];
  }
}

export const commands = http({ path: '/commands', controllers: [UserController] });
export const app = createApp([
  http({ children: [commands, graphql({ path: '/graphql', resolvers: [] })] }),
]);

export default defineConfig({
  app: () => app,
  plugins: [honoClientPlugin({ module: commands })],
});
```

## AppTypeの生成 {#generating-apptype}

型ファイルを生成するには `zelt build` を実行します:

```bash
pnpm zelt build
```

これにより、`AppType` を含む `<outDir>/<output>`(デフォルト: `generated/app-type.ts`)が生成されます。

## プログラムからの生成 {#programmatic-generation}

ビルドがZelt CLIによって駆動されない場合 — electron-viteパイプライン、カスタムビルドスクリプト、monorepoのタスクランナーなど — `GeneratorService.generateFromApp()` を直接使います。これはアプリの `http` featureを受け取り、生成された型ソースを文字列として返します:

```typescript
import { createApp, http } from '@zeltjs/core';
import { GeneratorService } from '@zeltjs/hono-client';
declare function writeFileSync(path: string, data: string, encoding: 'utf-8'): void;
const app = createApp([http({ controllers: [] })]);
// ---cut---
const generator = new GeneratorService();
const content = await generator.generateFromApp(app.http, { distDir: './dist' });

writeFileSync('./dist/app-type.generated.ts', content, 'utf-8');
```

これは、アプリのモジュールがコンパイルされた後のビルドステップとして実行してください — 例えば、ビルドされた出力に対して `node` から実行するスクリプトや、electron-viteの `buildStart` フックなどです。

### 生成オプション {#generate-options}

| オプション | 型 | 説明 |
|--------|------|-------------|
| `distDir` | `string` | ビルド済みアプリ出力のディレクトリ。生成されたimportはこれを基準に解決される |
| `portable` | `boolean` | `distDir` へのimportの代わりに、リテラル型を解決済みの自己完結型ファイルを出力する |
| `tsconfig` | `string` | portable 出力と ErrorHandler の解析に使う tsconfig のパス。ハンドラーの戻り値型を変えたら再生成してください。 |
| `projectRoot` | `string` | パス解決用のプロジェクトルート(`portable: true` の場合必須) |
| `allowExternalImports` | `readonly string[]` | portable 出力に `import(...)` として残すことを許可する追加の外部パッケージ名(例: `['valibot']`)。`hono` は常に許可 |
| `strict` | `boolean` | 型不明の応答がある場合にエラーで生成を停止する（`false` のときは生成を続行し、警告を受け取るには `onWarn` を指定する） |
| `onWarn` | `(message: string) => void` | 型不明の応答を検出した際の警告コールバック（`generateFromApp()` を直接呼ぶ場合、未指定では警告を出力しません。`honoClientPlugin` では既定で CLI 警告へ出力します） |

生成されたファイルがserverパッケージの外で消費される場合 — 例えばElectronのrendererや、serverの `dist` からimportできない別のフロントエンドworkspaceなど — `portable: true` を使ってください。デフォルトでは `hono` 以外の外部パッケージへの import は残らず、フレームワークのエラー型などの通常の外部型はインライン展開されます。一方、許可リスト外の symbol-only な brand / flavor 型は展開されずに交差型から除去されます（例えば branded な `string` はクライアント側では `string` になり、brand による型制約は働きません）。クライアント側でも `valibot` などを共有していて `Brand` や `Flavor` をそのまま残したい場合は、`allowExternalImports` で指定します。

### 生成されるapp-type.ts {#generated-app-typets}

```typescript
import type { Route, BuildAppType } from '@zeltjs/hono-client';
// ---cut---
// このファイルは @zeltjs/hono-client によって生成されます。編集しないでください。

export type AppType = BuildAppType<[
  Route<'GET', '/hello/:name', () => { message: string }>,
  Route<'POST', '/hello', (input: { name: string }) => { id: string }>,
]>;
```

## AppTypeの利用 {#using-apptype}

### 型安全なAPI Client {#type-safe-api-client}

```typescript
type AppType = {
  hello: {
    ':name': {
      $get(args: { param: { name: string } }): Promise<Response & { json(): Promise<{ message: string }> }>;
    };
  };
};
declare function hc<T>(baseUrl: string): T;
// ---cut---
const client = hc<AppType>('https://api.example.com');

// 完全に型付けされている - IDEの自動補完と型チェック
const response = await client.hello[':name'].$get({
  param: { name: 'world' },
});

if (response.ok) {
  const data = await response.json();
  // dataは { message: string } として型付けされる
  console.log(data.message);
}
```

### 型安全なClientでのテスト {#testing-with-type-safe-client}

```typescript
import { createApp, Controller, Get, request, http } from '@zeltjs/core';
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => Promise<void>): void;
declare function expect(value: any): { toBe(expected: any): void };
type AppType = {
  hello: {
    ':name': {
      $get(args: { param: { name: string } }): Promise<Response & { json(): Promise<{ message: string }> }>;
    };
  };
};
declare function hc<T>(baseUrl: string, options?: { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> }): T;

@Controller('/hello')
class HelloController {
  @Get('/:name')
  greet(req = request()) { const name = req.pathParam('name'); return { message: `Hello, ${name}!` }; }
}

const app = createApp([http({ controllers: [HelloController] })]);
const readyApp = await app.createRuntime();
// ---cut---
describe('Hello API', () => {
  const client = hc<AppType>('http://localhost', {
    fetch: (input, init) => readyApp.http.fetch(new Request(input, init)),
  });

  it('should return greeting', async () => {
    const res = await client.hello[':name'].$get({
      param: { name: 'world' },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.message).toBe('Hello, world!');
  });
});
```

## 仕組み {#how-it-works}

1. **メタデータ抽出** — build時にZeltアプリからroute metadataを読み取る
2. **型生成** — 抽出されたroute情報から `AppType` を生成する
3. **Client統合** — 生成された型がHonoの `hc` clientと統合する

生成された `AppType` はcontrollerのrouteをHonoのroute型にマッピングし、`hc` clientがパラメータとレスポンスの型を自動的に推論できるようにします。

## 成功データとエラー応答を混ぜる

200のJSONは素のデータを返し、それ以外は `response()` でstatusを明示します。プラグインはstatusと本文の対応を保持し、union全体を200のJSONとして包みません。サーバーの応答データはHonoに依存せず、このパッケージがHono client用のスキーマへ変換します。

```typescript
import { response } from '@zeltjs/core';

function findUser(found: boolean, res = response()) {
  if (!found) return res.status(404).json({ code: 'NOT_FOUND' });
  return { id: 'user-1' };
}
```

既定のハンドラーを使う場合、生成したクライアントではstatusが `200 | 404 | 500` となり、`res.json()` の型を対応する本文へ絞れます。Dateが文字列になることなど、JSONのシリアライズもクライアントの型へ反映します。リダイレクトと空応答はJSON本文を宣言しません。

通常版と portable 版の両方で、実際に適用される Middleware の `use()` と ErrorHandler の `onError()` も応答型に含まれます。生成時に参照するクラスは export してください。`next()` の結果は下流の応答をそのまま表します。任意の本文変換は推論できません。

`UnknownResponses<AppType>` から型不明の応答の `method`、`path`、`source` を取得できます。`ErrorResponses<AppType>` は型が確定した 4xx・5xx の `status`、`format`、`body` をルートごとに返します。例えば、業務 API だけを `module` に指定して生成し、次の型を CI で検査できます。

```ts
// @filename: generated/app-type.ts
import type { BuildAppType, Route } from '@zeltjs/hono-client';
import type { HttpReply } from '@zeltjs/core';
type Failure = () => HttpReply<{ code: 'FAILED' }, 500>;
export type AppType = BuildAppType<[
  Route<'GET', '/orders', () => { id: string }[], [], [['AppErrors', Failure]], 'none'>
]>;

// @filename: contract-check.ts
// ---cut---
import type { ErrorResponses, UnknownResponses } from '@zeltjs/hono-client';
import type { AppType } from './generated/app-type';

type AssertNever<T extends never> = T;
export type NoOpaqueReplies = AssertNever<UnknownResponses<AppType>>;
export type OnlyCodedErrors = AssertNever<
  Exclude<ErrorResponses<AppType>, { format: 'json'; body: { code: string } }>
>;
```

既定のハンドラーは `HTTPException` に指定された任意の応答を返せるため、最初の検査に失敗します。その機能を使わないモジュールでは、[エラーハンドラー](./error-handling.md)の最後に `StrictErrorHandler` を登録できます。

```ts
import { http, StrictErrorHandler } from '@zeltjs/core';

export const api = http({
  errorHandlers: [StrictErrorHandler],
});
```

`request(schema)` の入力エラーは 400・415 のままです。それ以外の未処理の例外は、`HTTPException` も含めて 500 の `INTERNAL_ERROR` になります。コントローラーやミドルウェアが直接返す型不明の応答は、引き続き `strict: true` で検出されます。
