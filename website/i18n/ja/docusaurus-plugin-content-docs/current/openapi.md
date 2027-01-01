---
---

# OpenAPI

`resolveRoutes(app.http)` からルート、適用される Middleware、ErrorHandler を読み取ります。同じステータスとメディアタイプの異なる応答は重複して一致できるよう `anyOf` にまとめます。全候補で必須の `code` が異なる文字列リテラルなら `oneOf` を使います。生の `Response` や戻り値全体が `unknown` の場合は、発生元付きの `default` 応答として出力し、警告を表示します（OpenAPI の `default` は既知ステータスには適用されません）。`response().status(201).json<unknown>(data)` のように本文だけが型不明なら、201 と JSON のメディアタイプを残したうえで警告を表示します。いずれの場合も `strict: true` を指定するとエラーで生成を停止します。

OpenAPI と Hono Client は、生成対象に symbol メソッドがあると、HTTP メソッド、パス、対象メソッド名を表示して生成を中止します。生成するルートには文字列のメソッド名を使ってください。Hono Client でモジュールを指定した場合、対象外のルートは検査しません。

Zeltはcontrollerから自動的にOpenAPI 3.1仕様を生成します — デコレータやアノテーションは不要です。

## 概要 {#overview}

`@zeltjs/openapi` パッケージは、build時にcontrollerのメソッドシグネチャを解析し、標準的なOpenAPI 3.1仕様を生成します。

## インストール {#installation}

import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

<Tabs groupId="pkg-manager">
  <TabItem value="npm" label="npm" default>
    ```bash
    npm install @zeltjs/openapi
    ```
  </TabItem>
  <TabItem value="pnpm" label="pnpm">
    ```bash
    pnpm add @zeltjs/openapi
    ```
  </TabItem>
  <TabItem value="bun" label="bun">
    ```bash
    bun add @zeltjs/openapi
    ```
  </TabItem>
</Tabs>

### Valibot adapterと併用する場合 {#with-the-valibot-adapter}

Valibotからschemaを生成する場合は、`@zeltjs/validator-valibot/openapi` を使い、`@valibot/to-json-schema` をインストールしてください:

<Tabs groupId="pkg-manager">
  <TabItem value="npm" label="npm" default>
    ```bash
    npm install @zeltjs/openapi @valibot/to-json-schema
    ```
  </TabItem>
  <TabItem value="pnpm" label="pnpm">
    ```bash
    pnpm add @zeltjs/openapi @valibot/to-json-schema
    ```
  </TabItem>
  <TabItem value="bun" label="bun">
    ```bash
    bun add @zeltjs/openapi @valibot/to-json-schema
    ```
  </TabItem>
</Tabs>

:::tip バージョン互換性
`@valibot/to-json-schema` は `valibot` のバージョンと合わせる必要があります。詳細は [Validation - Installation](./validation.md#installation) を参照してください。
:::

## 設定 {#configuration}

プロジェクトルートに `zelt.config.ts` ファイルを作成します:

```ts
// @filename: src/app.ts
import { createApp, http } from '@zeltjs/core';
export const app = createApp([http({ controllers: [] })]);

// @filename: zelt.config.ts
// ---cut---
import { defineConfig } from '@zeltjs/cli';
import { openapiPlugin } from '@zeltjs/openapi';

export default defineConfig({
  app: () => import('./src/app').then(m => m.app),
  plugins: [openapiPlugin({
    outDir: './generated',
    tsconfig: './tsconfig.json',
  })],
  build: { entry: './src/node.ts', outDir: './dist' },
});
```

Valibot でリクエストスキーマを生成する場合は、`@zeltjs/validator-valibot` と `@valibot/to-json-schema` をインストールしたうえで、`@zeltjs/validator-valibot/openapi` の `valibotAdapter` を `schemaAdapter` に渡してください。

`pnpm zelt build` で `generated/openapi.json` を生成します。`strict: true` では型不明の応答があるとルートと発生元を示してビルドを停止します。`module: api` を指定すると、アプリに登録した `api` とその子だけが対象です。既定のハンドラーには `HTTPException` の素通しがあるため、厳格なモジュールには[終端の ErrorHandler](./error-handling.md#response-contracts) が必要です。

## 生成されるopenapi.json {#generated-openapijson}

標準的なOpenAPI 3.1仕様:

```json
{
  "openapi": "3.1.0",
  "info": {
    "title": "zelt app",
    "version": "0.0.0"
  },
  "paths": {
    "/hello/{name}": {
      "get": {
        "parameters": [...],
        "responses": {...}
      }
    }
  },
  "components": {
    "schemas": {...}
  }
}
```

## 仕組み {#how-it-works}

Zeltは [Scramble](https://scramble.dedoc.co/) に着想を得た「ゼロアノテーション」アプローチを使用します:

1. **静的解析** — build時にcontrollerのメソッドシグネチャを解析する
2. **型抽出** — TypeScriptの型からrequest/responseの型を抽出する
3. **Schema生成** — TypeScriptの型をOpenAPI用のJSON Schemaに変換する

これにより、あなたのランタイムコードはクリーンなまま保たれます — validationのためにすでに書いているもの以外の、デコレータやschema定義は不要です。
