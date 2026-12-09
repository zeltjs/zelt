---
sidebar_label: GraphQL
---

# GraphQL

Zelt の `@zeltjs/graphql` は、TypeScript の型からスキーマを直接生成する **Code-first**、および GraphQL SDL から型付きヘルパーを生成する **Schema-first** の両方に対応した GraphQL フレームワークです。

この例では、次のパッケージをインストールしたプロジェクトを使います。

```bash
pnpm add @zeltjs/core @zeltjs/graphql @zeltjs/adapter-node @zeltjs/validator-valibot graphql valibot
pnpm add -D @zeltjs/cli typescript tsdown @rollup/plugin-swc @swc/core
```

## エンドポイントの作成 {#entry-points}

まずは `graphql()` を使ってエンドポイントを宣言します。

```ts
// @filename: status.resolver.ts
import { Query, Resolver } from '@zeltjs/graphql';

@Resolver()
export class StatusResolver {
  @Query()
  health(): { readonly status: boolean } {
    return { status: true };
  }
}

// @filename: app.ts
// ---cut---
import { createApp, http } from '@zeltjs/core';
import { graphql } from '@zeltjs/graphql';
import { StatusResolver } from './status.resolver';

export const app = createApp([
  http({
    children: [
      graphql({
        path: '/graphql',
        resolvers: [StatusResolver],
      }),
    ],
  }),
]);
```

---

## Code-first ベースレイヤー {#code-first}

Code-first の `@Query()`、`@Mutation()`、`@ResolveField()` は、TypeScript の戻り値型（`ts.Type`）を `.zelt/graphql/<key>.runtime.graphql` の SDL と prebuilt ランタイム manifest へ直接変換します。

通常のオブジェクト・配列・nullable・Promise・enum・カスタム `gqlScalar`・判別可能／構造的ユニオン・`@praha/byethrow` の `Result` / `ResultAsync`・ジェネリック型・再帰型・`Pick` / `Omit` がそのまま変換されます。専用のデコレータや冗長なスキーマ定義は不要です。

生成された `.zelt/graphql/<key>.runtime.graphql` は、`gql.tada` や `graphql-codegen` などのクライアントツールにそのまま渡せます。

### `Result` ユニオン・ジェネリクス・再帰型・`Pick`/`Omit` の返却 {#result-and-unions}

リゾルバは `@praha/byethrow` の `Result.Result<T, E>` や `Result.ResultAsync<T, E>` を返せます。次の例では内部型 `AccountRecord` から公開型 `Account` に必要な項目を取り出すため、SDL に `passwordHash` は含まれません。

```ts
// @filename: account.resolver.ts
import { Result } from '@praha/byethrow';
import type { ID } from '@zeltjs/graphql';
import { Mutation, Query, Resolver } from '@zeltjs/graphql';

type Account = {
  readonly id: ID;
  readonly email: string;
};

type AccountRecord = Account & { readonly passwordHash: string };

function toAccount({ id, email }: AccountRecord): Account {
  return { id, email };
}

type NotFound = {
  readonly kind: 'NOT_FOUND';
  readonly accountId: string;
};

type Forbidden = {
  readonly kind: 'FORBIDDEN';
  readonly reason: string;
};

type Page<T> = {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
};

type Category = {
  readonly name: string;
  readonly children: readonly Category[];
};

@Resolver()
export class AccountResolver {
  @Query()
  accountPreview(): Pick<Account, 'id' | 'email'> {
    return { id: 'acc-1', email: 'ada@example.com' };
  }

  @Query()
  asyncAccount(): Result.ResultAsync<Account, NotFound> {
    const record: AccountRecord = {
      id: 'acc-1',
      email: 'ada@example.com',
      passwordHash: 'stored-hash',
    };
    return Promise.resolve(Result.succeed(toAccount(record)));
  }

  @Query()
  accountPage(): Page<Account> {
    return { items: [], nextCursor: null };
  }

  @Query()
  categories(): Category {
    return { name: 'root', children: [] };
  }

  @Mutation()
  updateAccount(): Result.Result<Account, NotFound | Forbidden> {
    return Result.fail({ kind: 'FORBIDDEN', reason: 'insufficient_role' });
  }
}
```

生成される SDL の例：

```graphql
union ResultAccountNotFound = FailureNotFound | SuccessAccount

union MutationUpdateAccount = MutationUpdateAccountFailure | SuccessAccount

union MutationUpdateAccountFailureError = Forbidden | NotFound

enum SuccessAccountType {
  SUCCESS
}

enum FailureNotFoundType {
  FAILURE
}
```

`'Success'`・`'Failure'`・`'NOT_FOUND'`・`'FORBIDDEN'` のような単一文字列リテラルは 1 値の GraphQL `enum` として出力されるため、`.zelt/graphql/<key>.runtime.graphql` を読み込む `gql.tada` や `graphql-codegen` でもクライアント側の判別可能ユニオン型が `string` に広がらず狭い型のまま保たれます。

### カスタムスカラー（`gqlScalar`・`GqlOutput`・`scalars` 登録） {#custom-scalars}

カスタムスカラーは `gqlScalar('Name', { serialize })` で定義し、出力型には `GqlOutput<typeof Scalar>` を付けます。エンドポイント側では `graphql({ path, resolvers, scalars: [...] })` にスカラーコーデックを登録します。

```ts
// @filename: scalars.ts
import type { GqlOutput } from '@zeltjs/graphql';
import { gqlScalar } from '@zeltjs/graphql';

export type MoneyValue = { readonly cents: number };

export const MoneyScalar = gqlScalar('Money', {
  serialize: (value: MoneyValue) => `$${(value.cents / 100).toFixed(2)}`,
});

export type Money = GqlOutput<typeof MoneyScalar>;

// @filename: billing.resolver.ts
import { Result } from '@praha/byethrow';
import type { ID } from '@zeltjs/graphql';
import { Query, ResolveField, ResolveMultiField, Resolver } from '@zeltjs/graphql';
import type { Money } from './scalars';

type NotFound = { readonly kind: 'NOT_FOUND'; readonly sku: string };

type Product = {
  readonly id: ID;
  readonly price: Money;
  readonly discountedPrice: Money;
};

@Resolver()
export class BillingResolver {
  // 直接 @Query からカスタムスカラーを返す
  @Query()
  shippingFee(): Money {
    return { cents: 500 };
  }

  // @praha/byethrow の Result 内のカスタムスカラー -> ResultMoneyNotFound / SuccessMoney
  @Query()
  quotePrice(): Result.Result<Money, NotFound> {
    return Result.succeed({ cents: 1299 });
  }

  // 供給プロパティ・計算フィールドの両方にカスタムスカラーを持つ Model
  @Query()
  product(): Pick<Product, 'id'> {
    return { id: 'p1' };
  }

  @ResolveMultiField()
  loadProducts(
    refs: readonly Pick<Product, 'id'>[],
  ): ReadonlyMap<Product['id'], Pick<Product, 'price'>> {
    return new Map(refs.map(({ id }) => [id, { price: { cents: 2000 } }]));
  }

  @ResolveField()
  discountedPrice(parent: Pick<Product, 'price'>): Product['discountedPrice'] {
    return { cents: parent.price.cents - 250 };
  }
}

// @filename: app.ts
// ---cut---
import { createApp, http } from '@zeltjs/core';
import { graphql } from '@zeltjs/graphql';
import { BillingResolver } from './billing.resolver';
import { MoneyScalar } from './scalars';

export const app = createApp([
  http({
    children: [
      graphql({
        path: '/graphql',
        resolvers: [BillingResolver],
        scalars: [MoneyScalar],
      }),
    ],
  }),
]);
```

`GqlOutput<typeof MoneyScalar>` には通常の `MoneyValue` を代入できます。型エイリアスや推論された戻り値型、ジェネリック型を経由してもスカラー名を保持します。この例ではクエリの戻り値、`Result` のユニオン、Model の供給フィールドと計算フィールドで使っています。同じ TypeScript の値型でも、GraphQL 名の異なるスカラーを定義できます。

名前には ASCII の英字を一文字以上含めてください。`__` で始まる名前と、`String`、`Int`、`Float`、`Boolean`、`ID`、`Query`、`Mutation`、`Subscription` は予約されています。正規化後の名前も検証するため、`float` や `I-D` も登録できません。

`GqlOutput` とエンドポイントの `scalars` には、同じ `gqlScalar` の定義を使ってください。登録の照合にはスカラー名を使います。

未登録のスカラーを参照する型があると、Code-first の SDL 生成は失敗します。起動時には、Schema-first を含め、SDL に宣言したすべてのカスタムスカラーに登録済みの codec が必要です。生成されたランタイムマニフェストに載るスカラー名も、SDL でカスタムスカラーとして宣言する必要があります。`.zelt/graphql/<key>.runtime.ts` にはスカラー名がデータとして出力されます。codec は `graphql({ scalars: [...] })` に渡してください。

### 出力型の変換ポリシー {#output-type-policy}

Code-first で SDL を生成するときは、TypeScript の `strictNullChecks: true` が必要です。

#### 1. SDL で表現できない型はビルドエラー

GraphQL の出力型として正しく表現できない型は、暗黙に丸めずビルド時にエラーにします。

- `void`（`value: void` となる `Result.Success<void>` を含む）、フィールドを持たない空オブジェクト `{}`、単独の `null` / `undefined`。
- `any`、`unknown`、`never`、`bigint`、`symbol`、未解決のジェネリック型パラメータ。
- メソッド・関数・非公開プロパティ（`private` / `protected` / `#private`）を持つオブジェクト（メソッド付きクラスインスタンス、カスタム `gqlScalar` 未登録の `Date` / `Map`、ネストした `Promise` プロパティなど）。
- インデックスシグネチャ型（`Record<string, T>`）、空または異種タプル（`[]`、`[string, number]`）、プリミティブとオブジェクトの混在ユニオン（`string | number`、`Account | string`）、実行時に判別できないオブジェクトユニオン、異なる TypeScript 宣言同士の名前衝突（`GraphQL type name conflict`）。

オブジェクトユニオンの各メンバーは、実行時に一意に判別できる必要があります。必須プロパティのリテラル値の集合を互いに重ならないようにするか、別のメンバーの必須プロパティを `?: never` で除外します。TypeScript は `{ a: string } | { b: string }` に両方のキーを持つ値を許すため、SDL の生成時にこのユニオンを拒否します。

#### 2. クライアント側の型が広がる場合はビルド警告を出して許可

GraphQL SDL 上で型を広げれば表現できる型は、ビルド警告（`zelt build` / `zelt dev` では `ctx.warn`、codegen API では `onWarning`）を出力した上で変換を成功させます。

- 単一の boolean リテラル（`true`、`false`）は `Boolean` に広げられます（ユニオン判別子としての `ok: true | false` は実行時に `unionLiterals` で正確に判別されます）。
- 数値リテラル・数値リテラルユニオン・数値 enum（`200`、`200 | 404`）は `Float` に広げられます。
- 同種要素のタプル（`readonly [string, string]`）は GraphQL リスト（`[String!]!`）に広げられます。
- テンプレートリテラル等の文字列サブタイプ（`` `user_${string}` ``）や、一意な GraphQL enum 識別子にできない文字列リテラル（`""`、`'a-b' | 'a_b'`）は `String` に広げられます。

`string & { readonly __brand: 'UserId' }` や `number & { readonly __brand: 'Score' }` のような交差型のブランドは、それぞれ `String` と `Float` に変換されます。この変換では警告は出ません。

#### 3. 厳密マッピングと GraphQL パスベースの決定論的自動命名

生成される SDL 名は行番号やファイルパスに一切依存しません。宣言の行移動やファイル移動を行ってもスキーマ名は変わりません。

- **文字列リテラルと enum**: 識別子文字を含む単一文字列リテラル（`'Success'`、`'true'`）、複数文字列リテラルユニオン（`'draft' | 'published'`）、TypeScript の文字列 `enum` は、アルファベット順に並んだ GraphQL `enum` を生成し、実行時の値変換（`[['draft']]` → `[['DRAFT']]` のようなネスト配列を含む）を自動で行います。
- **名前付き型・ジェネリック型**: 宣言名を持つ型はその名前を維持します（`Account`）。ジェネリック型のインスタンス化は名前付き型引数を連結します（`Page<Account>` → `PageAccount`、`Result.Result<Account, NotFound>` → `ResultAccountNotFound`）。
- **無名型・`Pick` / `Omit`**: `Pick<Account, 'id' | 'email'>`、`Omit<AccountRecord, 'passwordHash'>`、インラインオブジェクト、インラインユニオン、あるいは無名型引数を含むジェネリック型（`Result.Result<Account, NotFound | Forbidden>` など）は、GraphQL スキーマ上のパスから決定論的に命名されます（`QueryAccountPreview`、`MutationUpdateAccount`、`MutationUpdateAccountFailure`、`MutationUpdateAccountFailureError`）。

---

## Model レイヤー: オンデマンド ID 解決とバッチ化 {#model-layer}

Model レイヤーは選択されたフィールドを解決し、DataLoader でデータ取得をまとめます。

Model はリゾルバクラスを縛る別モードでは**ありません**。`@Query()`、`@Mutation()`、`@ResolveField()` の戻り値型のどこかに単一キーの **`Pick<Model, 'id'>`** が現れると — 直接返す場合も、ページネーションオブジェクト（`{ items: readonly Pick<User, 'id'>[]; pageInfo }`）や `Result.Result<Pick<User, 'id'>, NotFound>` の中に含める場合も — Zelt が `@ResolveMultiField`、`@ResolveField`、`@Relation` を使って必要なフィールドだけをオンデマンド解決・バッチ化します。複数キーの `Pick<Account, 'id' | 'email'>` は通常の値オブジェクトのまま扱われます。

モデル型には公開フィールド（スカラー・enum・カスタムスカラー・値オブジェクト・ユニオン／`Result` を含む Code-first の全出力型に対応）と、`$` 始まりのサーバー内部専用プロパティを宣言します。

![リクエストに応じて Zelt が必要な resolver だけを呼ぶ流れ](/img/docs/graphql-resolution.ja.svg)

### Level 1: 最小構成（`@Query` と `@ResolveField`）

最もシンプルな構成は、ルートで対象の ID を選ぶ `@Query` と、その ID からフィールドの値を解決する `@ResolveField` の組み合わせです。

まず、モデルの型を定義します。識別子として `id: ID` を持ちます。

```ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
};
```

`ID` は `@zeltjs/graphql` が提供する型で、GraphQL の `ID!` を明示します。`string` は `String!` になります。

`ID<T extends string = string>` は、brand 付きの文字列（`ID<UserId>` など）を、brand を保ったまま GraphQL の `ID` として明示します（`ID` は `ID<string>` と同じです）。ID 以外の brand 付き `string`／`number` は `String`／`Float` として公開できます。

リゾルバでは、`@Query` が対象の ID を返し、`@ResolveField` が親の ID を受け取ってフィールドの値を返します。

```ts
// @filename: models.ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
};

// @filename: user.resolver.ts
// ---cut---
import { args, Query, ResolveField, Resolver } from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });

@Resolver()
export class UserResolver {
  // ① Query は対象の ID のみを返す
  @Query()
  user(input = args(GetUserInput)): Pick<User, 'id'> {
    return { id: input.id };
  }

  // ② 親の ID を受け取って、フィールドの値を個別に解決する
  @ResolveField()
  name(parent: Pick<User, 'id'>): User['name'] {
    return `User ${parent.id}`;
  }
}
```

このリゾルバから、次の GraphQL スキーマが自動生成されます。

```graphql
type Query {
  user(id: String!): User!
}

type User {
  id: ID!
  name: String!
}
```

---

### Level 2: 複数フィールドの集約（`@ResolveMultiField`）

複数のフィールドをまとめて解決する場合は、`@ResolveMultiField` を使います。戻り値の `Pick<User, ...>` で担当するプロパティを宣言し、`name` は `@ResolveField` で解決します。

**`@ResolveMultiField`** を使うと、ID から複数プロパティの値をまとめて一度に供給できます。

#### 1. モデルの拡張と非公開プロパティ (`$`)

モデルにプロパティを追加します。プロパティ名が `$` で始まるものは **GraphQL 非公開** となり、計算用や内部参照用のデータとして保持できます。

```ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly $familyNameFirst: boolean;
};
```

#### 2. `@ResolveMultiField` によるプロパティの一括解決

`@ResolveMultiField` を定義すると、複数の ID をまとめて受け取り、複数プロパティの値を一度に供給できます。

```ts
// @filename: models.ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly $familyNameFirst: boolean;
};

// @filename: user.resolver.ts
// ---cut---
import {
  args, Query, ResolveField, ResolveMultiField, Resolver,
} from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });
export const GetUsersInput = v.object({ ids: v.array(v.string()) });

const USERS_STORE = new Map<string, Pick<User, 'id' | 'firstName' | 'lastName' | '$familyNameFirst'>>([
  ['u1', { id: 'u1', firstName: '太郎', lastName: '山田', $familyNameFirst: true }],
  ['u2', { id: 'u2', firstName: 'John', lastName: 'Doe', $familyNameFirst: false }],
]);

@Resolver()
export class UserResolver {
  @Query()
  user(input = args(GetUserInput)): Pick<User, 'id'> {
    return { id: input.id };
  }

  @Query()
  users(input = args(GetUsersInput)): readonly Pick<User, 'id'>[] {
    return input.ids.map(id => ({ id }));
  }

  // ID の配列を受け取り、複数プロパティの値を一括供給する
  @ResolveMultiField()
  values(
    refs: readonly Pick<User, 'id'>[],
  ): ReadonlyMap<User['id'], Pick<User, 'firstName' | 'lastName' | '$familyNameFirst'>> {
    return new Map(refs.map(({ id }) => {
      const user = USERS_STORE.get(id);
      if (!user) throw new Error(`User ${id} not found`);
      return [id, user] as const;
    }));
  }

  // 依存プロパティをもとに計算フィールドを導出する
  @ResolveField()
  name(
    user: Pick<User, 'firstName' | 'lastName' | '$familyNameFirst'>,
  ): User['name'] {
    return user.$familyNameFirst
      ? `${user.lastName} ${user.firstName}`
      : `${user.firstName} ${user.lastName}`;
  }
}
```

ポイント：
- **公開プロパティの自動公開**: モデル型に宣言した、`$` で始まらないプロパティ（`firstName`, `lastName`）は自動で GraphQL フィールドとして公開されます。
- **計算フィールドの特化**: `@ResolveField` は「依存プロパティから値を導出する計算フィールド（`name`）」にのみ専念できます。引数に `Pick<User, ...>` を指定することで、必要なプロパティへの依存を宣言します。

#### フィールド解決のライフサイクルと依存グラフ

```mermaid
sequenceDiagram
    autonumber
    actor Client as クライアント
    participant Router as GraphQL 実行エンジン
    participant Query as @Query
    participant Multi as @ResolveMultiField (プロパティ供給)
    participant Field as @ResolveField (計算)

    Client->>Router: query { user(id: "u1") { name } }
    Router->>Query: user(id: "u1")
    Query-->>Router: { id: "u1" }
    Router->>Multi: values([{ id: "u1" }])
    Multi-->>Router: User の供給対象プロパティ
    Router->>Field: name(user)
    Field-->>Router: "山田 太郎"
    Router-->>Client: { data: { user: { name: "山田 太郎" } } }
```

```mermaid
flowchart TD
    Query["@Query user(id: 'u1')"] -->|① ID オブジェクトを返す| UserID["Pick&lt;User, 'id'&gt;<br/>{ id: 'u1' }"]
    UserID -->|② ID から複数プロパティを一括供給| UserSource["User の供給対象プロパティ (@ResolveMultiField)<br/>id, firstName, lastName, $familyNameFirst"]

    UserSource -->|自動公開| FieldFirst["firstName / lastName"]
    UserSource -->|依存宣言して計算| FieldName["@ResolveField name()<br/>→ '山田 太郎'"]
```

---

### Level 3: モデル同士の接続（`@Relation`）

複数のモデル（例: `User` と `Post`）の間の参照をつなぐのが **`@Relation`** です。

#### 1. 関連先モデルの定義

```ts
// @filename: user.ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly $familyNameFirst: boolean;
};

// @filename: post.ts
// ---cut---
import type { User } from './user';
import type { ID } from '@zeltjs/graphql';

export type Post = {
  readonly id: ID;
  readonly title: string;
  readonly author: User;
  readonly $authorId: User['id'];
};
```

#### 2. `@Relation` で関連先モデルの ID を返す

リレーションメソッドは、親の持つデータ（`$authorId` や `id`）から、**関連先モデルの ID** を選んで返します。

```ts
// @filename: models.ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
  readonly posts: readonly Post[];
  readonly firstName: string;
  readonly lastName: string;
  readonly $familyNameFirst: boolean;
};

export type Post = {
  readonly id: ID;
  readonly title: string;
  readonly author: User;
  readonly $authorId: User['id'];
};

// @filename: post.resolver.ts
// ---cut---
import { Relation, ResolveMultiField, Resolver } from '@zeltjs/graphql';
import type { Post, User } from './models';

export const POSTS = new Map<string, Pick<Post, 'id' | 'title' | '$authorId'>>([
  ['p1', { id: 'p1', title: 'Hello', $authorId: 'u1' }],
]);

@Resolver()
export class PostResolver {
  @ResolveMultiField()
  values(
    ids: readonly Pick<Post, 'id'>[],
  ): ReadonlyMap<Post['id'], Pick<Post, 'title' | '$authorId'>> {
    return new Map(ids.map(({ id }) => {
      const post = POSTS.get(id);
      if (!post) throw new Error(`Post ${id} not found`);
      return [id, post] as const;
    }));
  }

  @Relation()
  author(post: Pick<Post, '$authorId'>): Pick<User, 'id'> {
    return { id: post.$authorId };
  }
}
```

`User` にも `readonly posts: readonly Post[]` を宣言し、`UserResolver` に次のメソッドを追加します。

```ts
// @filename: models.ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
  readonly posts: readonly Post[];
  readonly firstName: string;
  readonly lastName: string;
  readonly $familyNameFirst: boolean;
};

export type Post = {
  readonly id: ID;
  readonly title: string;
  readonly author: User;
  readonly $authorId: User['id'];
};

// @filename: post.resolver.ts
import { Relation, ResolveMultiField, Resolver } from '@zeltjs/graphql';
import type { Post, User } from './models';

export const POSTS = new Map<string, Pick<Post, 'id' | 'title' | '$authorId'>>([
  ['p1', { id: 'p1', title: 'Hello', $authorId: 'u1' }],
]);

@Resolver()
export class PostResolver {
  @ResolveMultiField()
  values(
    ids: readonly Pick<Post, 'id'>[],
  ): ReadonlyMap<Post['id'], Pick<Post, 'title' | '$authorId'>> {
    return new Map(ids.map(({ id }) => {
      const post = POSTS.get(id);
      if (!post) throw new Error(`Post ${id} not found`);
      return [id, post] as const;
    }));
  }

  @Relation()
  author(post: Pick<Post, '$authorId'>): Pick<User, 'id'> {
    return { id: post.$authorId };
  }
}

// @filename: user.resolver.ts
import type { Post } from './models';
import { Relation } from '@zeltjs/graphql';
import { POSTS } from './post.resolver';
import {
  args, Query, ResolveField, ResolveMultiField, Resolver,
} from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });
export const GetUsersInput = v.object({ ids: v.array(v.string()) });

const USERS_STORE = new Map<string, Pick<User, 'id' | 'firstName' | 'lastName' | '$familyNameFirst'>>([
  ['u1', { id: 'u1', firstName: '太郎', lastName: '山田', $familyNameFirst: true }],
  ['u2', { id: 'u2', firstName: 'John', lastName: 'Doe', $familyNameFirst: false }],
]);

@Resolver()
export class UserResolver {
  @Query()
  user(input = args(GetUserInput)): Pick<User, 'id'> {
    return { id: input.id };
  }

  @Query()
  users(input = args(GetUsersInput)): readonly Pick<User, 'id'>[] {
    return input.ids.map(id => ({ id }));
  }

  // ID の配列を受け取り、複数プロパティの値を一括供給する
  @ResolveMultiField()
  values(
    refs: readonly Pick<User, 'id'>[],
  ): ReadonlyMap<User['id'], Pick<User, 'firstName' | 'lastName' | '$familyNameFirst'>> {
    return new Map(refs.map(({ id }) => {
      const user = USERS_STORE.get(id);
      if (!user) throw new Error(`User ${id} not found`);
      return [id, user] as const;
    }));
  }

  // 依存プロパティをもとに計算フィールドを導出する
  @ResolveField()
  name(
    user: Pick<User, 'firstName' | 'lastName' | '$familyNameFirst'>,
  ): User['name'] {
    return user.$familyNameFirst
      ? `${user.lastName} ${user.firstName}`
      : `${user.firstName} ${user.lastName}`;
  }

// ---cut---
  @Relation()
  posts(
    parents: readonly Pick<User, 'id'>[],
  ): ReadonlyMap<User['id'], readonly Pick<Post, 'id'>[]> {
    return new Map(parents.map(parent => [
      parent.id,
      [...POSTS.values()]
        .filter(post => post.$authorId === parent.id)
        .map(post => ({ id: post.id })),
    ]));
  }
// ---cut-after---
}
```

エンドポイントにも両方のリゾルバを登録します。`src/app.ts` を次のように更新します。

```ts
// @filename: src/models.ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
  readonly posts: readonly Post[];
  readonly firstName: string;
  readonly lastName: string;
  readonly $familyNameFirst: boolean;
};

export type Post = {
  readonly id: ID;
  readonly title: string;
  readonly author: User;
  readonly $authorId: User['id'];
};

// @filename: src/post.resolver.ts
import { Relation, ResolveMultiField, Resolver } from '@zeltjs/graphql';
import type { Post, User } from './models';

export const POSTS = new Map<string, Pick<Post, 'id' | 'title' | '$authorId'>>([
  ['p1', { id: 'p1', title: 'Hello', $authorId: 'u1' }],
]);

@Resolver()
export class PostResolver {
  @ResolveMultiField()
  values(
    ids: readonly Pick<Post, 'id'>[],
  ): ReadonlyMap<Post['id'], Pick<Post, 'title' | '$authorId'>> {
    return new Map(ids.map(({ id }) => {
      const post = POSTS.get(id);
      if (!post) throw new Error(`Post ${id} not found`);
      return [id, post] as const;
    }));
  }

  @Relation()
  author(post: Pick<Post, '$authorId'>): Pick<User, 'id'> {
    return { id: post.$authorId };
  }
}

// @filename: src/user.resolver.ts
import type { Post } from './models';
import { Relation } from '@zeltjs/graphql';
import { POSTS } from './post.resolver';
import {
  args, Query, ResolveField, ResolveMultiField, Resolver,
} from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });
export const GetUsersInput = v.object({ ids: v.array(v.string()) });

const USERS_STORE = new Map<string, Pick<User, 'id' | 'firstName' | 'lastName' | '$familyNameFirst'>>([
  ['u1', { id: 'u1', firstName: '太郎', lastName: '山田', $familyNameFirst: true }],
  ['u2', { id: 'u2', firstName: 'John', lastName: 'Doe', $familyNameFirst: false }],
]);

@Resolver()
export class UserResolver {
  @Query()
  user(input = args(GetUserInput)): Pick<User, 'id'> {
    return { id: input.id };
  }

  @Query()
  users(input = args(GetUsersInput)): readonly Pick<User, 'id'>[] {
    return input.ids.map(id => ({ id }));
  }

  // ID の配列を受け取り、複数プロパティの値を一括供給する
  @ResolveMultiField()
  values(
    refs: readonly Pick<User, 'id'>[],
  ): ReadonlyMap<User['id'], Pick<User, 'firstName' | 'lastName' | '$familyNameFirst'>> {
    return new Map(refs.map(({ id }) => {
      const user = USERS_STORE.get(id);
      if (!user) throw new Error(`User ${id} not found`);
      return [id, user] as const;
    }));
  }

  // 依存プロパティをもとに計算フィールドを導出する
  @ResolveField()
  name(
    user: Pick<User, 'firstName' | 'lastName' | '$familyNameFirst'>,
  ): User['name'] {
    return user.$familyNameFirst
      ? `${user.lastName} ${user.firstName}`
      : `${user.firstName} ${user.lastName}`;
  }

  @Relation()
  posts(
    parents: readonly Pick<User, 'id'>[],
  ): ReadonlyMap<User['id'], readonly Pick<Post, 'id'>[]> {
    return new Map(parents.map(parent => [
      parent.id,
      [...POSTS.values()]
        .filter(post => post.$authorId === parent.id)
        .map(post => ({ id: post.id })),
    ]));
  }
}

// @filename: src/app.ts
// ---cut---
import { createApp, http } from '@zeltjs/core';
import { graphql } from '@zeltjs/graphql';
import { UserResolver } from './user.resolver';
import { PostResolver } from './post.resolver';

export const app = createApp([
  http({ children: [
    graphql({ path: '/graphql', resolvers: [UserResolver, PostResolver] }),
  ] }),
]);
```

#### ネストしたクエリの実行とキャッシュ再利用

```graphql
query {
  users(ids: ["u1", "u2"]) {
    name
    posts {
      title
      author {
        name
      }
    }
  }
}
```

```mermaid
flowchart TD
    Q["1. Query.users が ID ['u1', 'u2'] を返す"]
    M1["2. User 供給元が 'u1', 'u2' のデータを一括バッチ取得"]
    F1["3. 各ユーザーの name を計算 & posts を一括検索"]
    M2["4. Post 供給元が全関連 Post のデータを一括バッチ取得"]
    R["5. Post.author が親の $authorId から ID を抽出"]
    Reuse["6. 著者 ID が 'u1'/'u2' ならキャッシュ再利用（新規のみ追加バッチ）"]
    Resp["7. クライアントへレスポンス返却"]

    Q --> M1 --> F1 --> M2 --> R --> Reuse --> Resp
```

リレーションは関連先モデルの ID を返します。バッチ形式の `@ResolveMultiField` で複数 ID のプロパティをまとめて供給することで、DataLoader を手動管理せずに取得処理を集約できます。

---

### ページネーション・`Result`・`@Mutation` との組み合わせ {#model-composition}

Model レイヤーは Code-first 出力エンジン上に構築されているため、`Pick<User, 'id'>` をページネーションオブジェクトや `@praha/byethrow` の `Result` ユニオン、同じリゾルバクラス内の `@Mutation()` とそのまま組み合わせられます。モデル自身のフィールドにも enum・カスタムスカラー・値オブジェクト・`Result` ユニオンを使えます。

```ts
// @filename: models.ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
  readonly role: 'admin' | 'member';
};

export type NotFound = {
  readonly kind: 'NOT_FOUND';
  readonly userId: string;
};

// @filename: user.resolver.ts
// ---cut---
import { Result } from '@praha/byethrow';
import { args, Mutation, Query, ResolveMultiField, Resolver } from '@zeltjs/graphql';
import * as v from 'valibot';
import type { NotFound, User } from './models';

export const FindUserInput = v.object({ id: v.string() });

const USERS = new Map<string, Pick<User, 'name' | 'role'>>([
  ['u1', { name: 'Ada', role: 'admin' }],
  ['u2', { name: 'Grace', role: 'member' }],
]);

@Resolver()
export class ComposedUserResolver {
  // ページネーション付き Query: items は @ResolveMultiField でバッチ解決される
  @Query()
  users(): {
    readonly items: readonly Pick<User, 'id'>[];
    readonly pageInfo: { readonly hasNextPage: boolean; readonly nextCursor: string | null };
  } {
    return {
      items: [{ id: 'u1' }, { id: 'u2' }],
      pageInfo: { hasNextPage: false, nextCursor: null },
    };
  }

  @Query()
  findUser(input = args(FindUserInput)): Result.Result<Pick<User, 'id'>, NotFound> {
    if (!USERS.has(input.id)) {
      return Result.fail({ kind: 'NOT_FOUND', userId: input.id });
    }
    return Result.succeed({ id: input.id });
  }

  // 同じリゾルバクラス内の @Mutation でも Result + Model 参照をそのまま返せる
  @Mutation()
  promoteUser(input = args(FindUserInput)): Result.Result<Pick<User, 'id'>, NotFound> {
    const existing = USERS.get(input.id);
    if (!existing) return Result.fail({ kind: 'NOT_FOUND', userId: input.id });
    USERS.set(input.id, { ...existing, role: 'admin' });
    return Result.succeed({ id: input.id });
  }

  @ResolveMultiField()
  values(
    refs: readonly Pick<User, 'id'>[],
  ): ReadonlyMap<User['id'], Pick<User, 'name' | 'role'>> {
    return new Map(refs.map(({ id }) => {
      const user = USERS.get(id);
      if (!user) throw new Error(`User ${id} not found`);
      return [id, user] as const;
    }));
  }
}
```

---

## 呼び出し形式（単体・バッチ） {#invocation-modes}

`ResolveMultiField`、`Relation`、`ResolveField` はすべて統一された規約に従います。**引数の型が配列かどうか** で自動的に単体実行かバッチ実行かが決まります。

| 形式 | 引数の型 | 戻り値の型 | 動作 |
| --- | --- | --- | --- |
| **単体形式** | `Pick<Model, ...>` | `Result` / `Promise<Result>` | 親 1 件ごとに呼び出される |
| **バッチ形式** | `readonly Pick<Model, ...>[]` | `ReadonlyMap<ID, Result>` / `Promise<...>` | 複数の親をまとめて 1 回呼び出される |

デコレータに追加のオプションを指定する必要はありません。

```ts
// @filename: models.ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly $familyNameFirst: boolean;
};

// @filename: user.resolver.ts
import {
  args, Query, ResolveField, ResolveMultiField, Resolver,
} from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });
export const GetUsersInput = v.object({ ids: v.array(v.string()) });

const USERS_STORE = new Map<string, Pick<User, 'id' | 'firstName' | 'lastName' | '$familyNameFirst'>>([
  ['u1', { id: 'u1', firstName: '太郎', lastName: '山田', $familyNameFirst: true }],
  ['u2', { id: 'u2', firstName: 'John', lastName: 'Doe', $familyNameFirst: false }],
]);

@Resolver()
export class UserResolver {
  @Query()
  user(input = args(GetUserInput)): Pick<User, 'id'> {
    return { id: input.id };
  }

  @Query()
  users(input = args(GetUsersInput)): readonly Pick<User, 'id'>[] {
    return input.ids.map(id => ({ id }));
  }

// ---cut---
@ResolveMultiField()
values(
  user: Pick<User, 'id'>,
): Pick<User, 'firstName' | 'lastName' | '$familyNameFirst'> {
  const found = USERS_STORE.get(user.id);
  if (!found) throw new Error(`User ${user.id} not found`);
  return found;
}
// ---cut-after---
  // 依存プロパティをもとに計算フィールドを導出する
  @ResolveField()
  name(
    user: Pick<User, 'firstName' | 'lastName' | '$familyNameFirst'>,
  ): User['name'] {
    return user.$familyNameFirst
      ? `${user.lastName} ${user.firstName}`
      : `${user.firstName} ${user.lastName}`;
  }
}
```

単体形式でも同一 operation 内で同じ ID が現れた場合はキャッシュが再利用されますが、未取得の ID は個別に呼び出されるため、複数 ID の値をまとめて取得できる場合は配列を受け取るバッチ形式を推奨します。

---

## 実行・キャッシュ・契約のルール {#runtime-contract}

- **モデル型と解決方法**: 公開フィールドはモデル型に宣言します。各プロパティは `@ResolveMultiField` または対応する `@ResolveField`・`@Relation` で解決します。未宣言フィールド、解決方法の欠落・重複、宣言と戻り値の型の不一致はビルド時エラーです。ID だけを使って各フィールドを解決する場合、`@ResolveMultiField` は不要です。
- **ID オブジェクトの返却**: 単一キーの `Pick<Model, 'id'>`（例: `{ id: input.id }`）は、`@Query`・`@Mutation`・`@Relation`・ネストした出力オブジェクトやユニオンのどこに現れてもオンデマンド解決されます。複数キーの `Pick<Model, 'id' | 'name'>` は通常の値オブジェクトのまま扱われます。
- **必要な resolver だけを実行**: Zelt は、クライアントが要求したフィールドの resolver だけを呼びます。resolver が `Pick<Model, ...>` で宣言した依存プロパティは、それを解決する `@ResolveMultiField` または `@ResolveField` が先に解決します。要求にも依存にも含まれない resolver は呼ばれません。依存の循環はビルド時エラーです。
- **入力の重複排除**: バッチ形式のメソッドには、重複のない ID 配列が渡されます。
- **ID と存在**: Query・Mutation・Relation が返した ID は、そのモデルが存在することを意味します。`@ResolveMultiField` は ID に対して `null` を返せません。ID に対応するデータがない場合は throw します。`null` や `Result` の失敗を返すかどうかは、ID を選ぶ操作側の戻り値の型で決めます。
- **Map の整合性**: バッチ形式の戻り値 `ReadonlyMap` は、入力されたすべての ID をキーとして含める必要があります。各値は戻り値の型に従います。非 null のリスト型リレーションに関連先がない場合は空配列を返します。
- **キャッシュの範囲**。Query は同じ操作内で Model キャッシュを共有します。Mutation は最上位のフィールドごとに新しいキャッシュを作り、そのフィールドの子の選択で共有します。
- **エラーハンドリング**: 取得失敗や例外は自動でフォールバックされず、GraphQL エラーとして schema の nullability に従って上位へ伝播します。

---

## Schema-first {#schema-first}

既存の GraphQL スキーマ（SDL）を起点として開発する場合は、Schema-first モードを利用できます。

```graphql
type Query {
  product(id: ID!): Product
}

type Product {
  id: ID!
  name: String!
}
```

```bash
zelt graphql codegen --schema src/graphql/schema.graphql --out src/generated/graphql.ts
```

`zelt build` は Schema-first の resolver-checks ファイルも生成しますが、TypeScript の型検査は実行しません。生成後、そのファイルを `tsconfig.json` の対象に含めて `tsc --noEmit` を実行し、SDL とリゾルバの対応を検証します。

このコマンドにより、スキーマに対応する型付きヘルパー `Gql` と `schema` export が生成されます。

```ts
// @filename: src/generated/graphql.ts
import type { StandardSchemaV1 } from '@zeltjs/graphql';
import { readGraphqlArgs, validateGraphqlArgs } from '@zeltjs/graphql';

export const schema = { sdl: "type Query { product(id: ID!): Product }\ntype Product { id: ID!, name: String! }" } as const;

export namespace Gql {
  export namespace Query {
    export namespace product {
      export type Args = {
    readonly id: string;
  };
      export type Result = Gql.Product | null;
      export function args(): Args;
      export function args<Schema extends StandardSchemaV1<unknown, Args>>(
        schema: Schema,
      ): StandardSchemaV1.InferOutput<Schema>;
      export function args(schema?: StandardSchemaV1): Args {
        return schema ? (validateGraphqlArgs(schema) as Args) : readGraphqlArgs<Args>();
      }
    }
  }
  export type Product = {
    readonly id: string;
    readonly name: string;
  };
}

// @filename: src/graphql/product.resolver.ts
// ---cut---
import { Query, Resolver } from '@zeltjs/graphql';
import { Gql } from '../generated/graphql';

@Resolver()
export class ProductResolver {
  @Query()
  product(input = Gql.Query.product.args()): Gql.Query.product.Result {
    return { id: input.id, name: 'Keyboard' };
  }
}
```

生成された `schema` を `graphql()` に渡してマウントします。

```ts
// @filename: src/generated/graphql.ts
import type { StandardSchemaV1 } from '@zeltjs/graphql';
import { readGraphqlArgs, validateGraphqlArgs } from '@zeltjs/graphql';

export const schema = { sdl: "type Query { product(id: ID!): Product }\ntype Product { id: ID!, name: String! }" } as const;

export namespace Gql {
  export namespace Query {
    export namespace product {
      export type Args = {
    readonly id: string;
  };
      export type Result = Gql.Product | null;
      export function args(): Args;
      export function args<Schema extends StandardSchemaV1<unknown, Args>>(
        schema: Schema,
      ): StandardSchemaV1.InferOutput<Schema>;
      export function args(schema?: StandardSchemaV1): Args {
        return schema ? (validateGraphqlArgs(schema) as Args) : readGraphqlArgs<Args>();
      }
    }
  }
  export type Product = {
    readonly id: string;
    readonly name: string;
  };
}

// @filename: src/graphql/product.resolver.ts
import { Query, Resolver } from '@zeltjs/graphql';
import { Gql } from '../generated/graphql';

@Resolver()
export class ProductResolver {
  @Query()
  product(input = Gql.Query.product.args()): Gql.Query.product.Result {
    return { id: input.id, name: 'Keyboard' };
  }
}

// @filename: src/app.ts
// ---cut---
import { createApp, http } from '@zeltjs/core';
import { graphql } from '@zeltjs/graphql';
import { schema } from './generated/graphql';
import { ProductResolver } from './graphql/product.resolver';

export const app = createApp([
  http({
    children: [
      graphql({
        path: '/graphql',
        resolvers: [ProductResolver],
        schema,
      }),
    ],
  }),
]);
```

---

## Build flow と設定 {#build-flow}

`zelt.config.ts` に `graphqlPlugin()` を登録します。

```ts
// @filename: models.ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
};

// @filename: user.resolver.ts
import { args, Query, ResolveField, Resolver } from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });

@Resolver()
export class UserResolver {
  // ① Query は対象の ID のみを返す
  @Query()
  user(input = args(GetUserInput)): Pick<User, 'id'> {
    return { id: input.id };
  }

  // ② 親の ID を受け取って、フィールドの値を個別に解決する
  @ResolveField()
  name(parent: Pick<User, 'id'>): User['name'] {
    return `User ${parent.id}`;
  }
}

// @filename: src/app.ts
import { createApp, http } from '@zeltjs/core';
import { graphql } from '@zeltjs/graphql';
import { UserResolver } from '../user.resolver';

export const app = createApp([
  http({
    children: [
      graphql({
        path: '/graphql',
        resolvers: [UserResolver],
      }),
    ],
  }),
]);

// @filename: index.ts
// ---cut---
import { defineConfig } from '@zeltjs/cli';
import { graphqlPlugin } from '@zeltjs/graphql/codegen';
import { valibotAdapter } from '@zeltjs/validator-valibot/openapi';

export default defineConfig({
  app: () => import('./src/app').then((m) => m.app),
  plugins: [graphqlPlugin({ schemaAdapter: valibotAdapter })],
  build: { command: 'pnpm exec tsdown' },
  dev: { entry: './src/node.ts' },
});
```

Node 向けのビルドではデコレータを変換します。`tsdown.config.ts` に設定します。

```ts
import swc from '@rollup/plugin-swc';
import { defineConfig } from 'tsdown';

export default defineConfig({
  plugins: [swc({
    swc: {
      jsc: {
        parser: { syntax: 'typescript', decorators: true },
        transform: {
          legacyDecorator: false,
          decoratorMetadata: false,
          decoratorVersion: '2022-03',
        },
      },
    },
  })],
  entry: { node: 'src/node.ts' },
  outDir: 'dist',
  format: ['esm'],
  target: 'es2022',
  platform: 'node',
  fixedExtension: false,
  deps: { neverBundle: [/^@zeltjs\//] },
});
```

`zelt build` または `zelt dev` を実行すると、プラグインがスキーマ解析と `.zelt/prebuilt.ts`・`.zelt/graphql/<key>.runtime.graphql` への事前コンパイルを自動で行います。

プラットフォームのエントリファイル（`node.ts` 等）では、生成された `zeltPrebuilt` をアダプターに渡します。

```ts
// @filename: src/models.ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
};

// @filename: src/user.resolver.ts
import { args, Query, ResolveField, Resolver } from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });

@Resolver()
export class UserResolver {
  // ① Query は対象の ID のみを返す
  @Query()
  user(input = args(GetUserInput)): Pick<User, 'id'> {
    return { id: input.id };
  }

  // ② 親の ID を受け取って、フィールドの値を個別に解決する
  @ResolveField()
  name(parent: Pick<User, 'id'>): User['name'] {
    return `User ${parent.id}`;
  }
}

// @filename: src/app.ts
import { createApp, http } from '@zeltjs/core';
import { graphql } from '@zeltjs/graphql';
import { UserResolver } from './user.resolver';

export const app = createApp([
  http({
    children: [
      graphql({
        path: '/graphql',
        resolvers: [UserResolver],
      }),
    ],
  }),
]);

// @filename: .zelt/prebuilt.d.ts
import type { ZeltPrebuilt } from '@zeltjs/core';
export declare const zeltPrebuilt: ZeltPrebuilt;
// @filename: src/node.ts
// ---cut---
import { onNode } from '@zeltjs/adapter-node';
import { app } from './app';
import { zeltPrebuilt } from '../.zelt/prebuilt';

const nodeApp = await onNode(app, { prebuilt: zeltPrebuilt });
```

---

## 契約範囲と整合性検査 {#current-limitations}

GraphQL 機能の動作にはビルド時に生成された prebuilt モジュールが必要です。モジュールやエンドポイントの prebuilt entry が欠落している場合、起動時にエラーをスローしてフェイルファストします。

検査の役割はビルド時と起動時で明確に分かれています：

- **ビルド時 (`zelt build` / `zelt dev`)**:
  TypeScript の解析エンジンが出力型・モデル定義・供給元・依存関係・リレーションを解析し、最新の manifest と SDL を生成します。
- **起動時**:
  prebuilt entry の存在、エンドポイントの path、リゾルバ名、デコレータの種類、公開フィールド名を検証します。型とリレーションの nullability / 配列を照合する対象は、prebuilt の manifest と SDL です。起動時にはリゾルバの TypeScript 型を再解析しません。型を変更したら prebuilt を再生成し、アプリと一緒にデプロイします。

---

## HTTP 仕様の扱い {#http}

HTTP レベルの処理は `graphql-http`、実行は `graphql-js` に準拠しています。

- **メソッド**: `GET` は Query のみ、`POST` は Query と Mutation を受け付けます。
- **ヘッダー**: `POST` 時の `Content-Type: application/json` をサポートし、`Accept: application/graphql-response+json` に対応しています。
- **ステータスコード**: `application/graphql-response+json` 利用時、構文エラー・検証エラー・変数エラーは HTTP 400、実行結果は HTTP 200 となります。
