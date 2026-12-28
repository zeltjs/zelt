---
---

# OpenAPI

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

`zelt.config.ts` の `plugins` に次のプラグインを追加します。Valibotでリクエスト本文を検証する場合は、例のようにアダプターを指定します。

```typescript
import { openapiPlugin } from '@zeltjs/openapi';
import { valibotAdapter } from '@zeltjs/validator-valibot/openapi';

openapiPlugin({
  outDir: './generated',
  tsconfig: './tsconfig.json',
  schemaAdapter: valibotAdapter,
  strict: true,
});
```

## OpenAPI仕様の生成 {#generating-openapi-spec}

`pnpm exec zelt build` で `generated/openapi.json` を生成します。直接 `generateOpenApi` を呼ぶ場合は `outDir` の代わりに `distDir` を指定します。

### 応答の検証 {#configuration-options}

ルートに適用されるMiddlewareとErrorHandlerの戻り値、認可・本文検証のエラー、既定の500をControllerの応答とまとめます。同じステータスとメディア型に複数の本文がある場合は `anyOf` で表します。

`strict: true` では、生の `Response` や型を特定できない本文があると、ルートと発生元を示して生成を停止します。既存の仕様書は上書きしません。既定では生成を続け、該当操作の `x-zelt-unknown-responses` に発生元を記録します。

この検査は宣言された戻り値を対象とします。任意の `throw` の検出や、エラー本文への `code` の強制は行いません。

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
