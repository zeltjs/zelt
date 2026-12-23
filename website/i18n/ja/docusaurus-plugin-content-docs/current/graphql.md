---
sidebar_label: GraphQL
---

# GraphQL

Zelt の `@zeltjs/graphql` は、TypeScript の型からスキーマを生成する **Code-first**、および GraphQL SDL から型定義を生成する **Schema-first** の両方に対応した GraphQL フレームワークです。

この例では、次のパッケージをインストールしたプロジェクトを使います。

```bash
pnpm add @zeltjs/core @zeltjs/graphql @zeltjs/adapter-node @zeltjs/validator-valibot graphql valibot
pnpm add -D @zeltjs/cli typescript tsdown @rollup/plugin-swc @swc/core
```

## エンドポイントの作成 {#entry-points}

まずは `graphql()` を使ってエンドポイントを宣言します。

```ts
// @filename: models.ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
};

// @filename: user.resolver.ts
import { args, type ModelRef, Query, ResolveMultiField, Resolver } from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });

@Resolver()
export class UserResolver {
  // ① Query は対象の ID のみを返す
  @Query()
  user(input = args(GetUserInput)): ModelRef<User> {
    return { id: input.id };
  }

  // ② 親の ID を受け取って、フィールドの値を個別に解決する
  @ResolveMultiField()
  name(parent: Pick<User, 'id'>): Pick<User, 'name'> {
    return { name: `User ${parent.id}` };
  }
}

// @filename: app.ts
// ---cut---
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
```

---

## Code-first {#code-first}

Zelt の GraphQL では、IDの選定とフィールドの解決を明確に分けています。
戻り値の型から出力型を生成します。`ModelRef<Model>` の位置では、返された ID を使ってリクエストされたフィールドを解決します。

- Model 型を宣言
- `@Query` でModelの ID / ID List を返す
- `@ResolveMultiField` で ID から実データを解決して返す

が基本の流れとなります

![リクエストに応じて Zelt が必要な resolver だけを呼ぶ流れ](/img/docs/graphql-resolution.ja.svg)


### Level 1: 最小構成（`@Query` と `@ResolveMultiField`）

最もシンプルな構成は、ルートで対象の ID を選ぶ `@Query` と、その ID からフィールドの値を解決する `@ResolveMultiField` の組み合わせです。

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

リゾルバでは、`@Query` が対象の ID を返し、`@ResolveMultiField` が親の ID を受け取ってフィールドの値を返します。

```ts
// @filename: models.ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
};

// @filename: user.resolver.ts
// ---cut---
import { args, type ModelRef, Query, ResolveMultiField, Resolver } from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });

@Resolver()
export class UserResolver {
  // ① Query は対象の ID のみを返す
  @Query()
  user(input = args(GetUserInput)): ModelRef<User> {
    return { id: input.id };
  }

  // ② 親の ID を受け取って、フィールドの値を個別に解決する
  @ResolveMultiField()
  name(parent: Pick<User, 'id'>): Pick<User, 'name'> {
    return { name: `User ${parent.id}` };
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

複数のフィールドをまとめて解決する場合は、`@ResolveMultiField` を使います。戻り値の `Pick<User, ...>` で担当するプロパティを宣言し、`name` は `@ResolveMultiField` で解決します。

そこで **`@ResolveMultiField`** を使って、ID から複数プロパティの値をまとめて一度に供給します。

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
  args, type ModelRef, Query, ResolveMultiField, Resolver,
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
  user(input = args(GetUserInput)): ModelRef<User> {
    return { id: input.id };
  }

  @Query()
  users(input = args(GetUsersInput)): readonly ModelRef<User>[] {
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
  @ResolveMultiField()
  name(
    user: Pick<User, 'firstName' | 'lastName' | '$familyNameFirst'>,
  ): Pick<User, 'name'> {
    return { name: user.$familyNameFirst
      ? `${user.lastName} ${user.firstName}`
      : `${user.firstName} ${user.lastName}` };
  }
}
```

ポイント：
- **公開プロパティの自動公開**: モデル型に宣言した、`$` で始まらないプロパティ（`firstName`, `lastName`）は自動で GraphQL フィールドとして公開されます。
2つ目のメソッドでは必要なプロパティだけを受け取り、`{ name }` を返します。

#### フィールド解決のライフサイクルと依存グラフ

```mermaid
sequenceDiagram
    autonumber
    actor Client as クライアント
    participant Router as GraphQL 実行エンジン
    participant Query as @Query
    participant Multi as @ResolveMultiField (プロパティ供給)
    participant Field as @ResolveMultiField (計算)

    Client->>Router: query { user(id: "u1") { name } }
    Router->>Query: user(id: "u1")
    Query-->>Router: { id: "u1" }
    Router->>Multi: values([{ id: "u1" }])
    Multi-->>Router: User の供給対象プロパティ
    Router->>Field: name(user)
    Field-->>Router: { name: "山田 太郎" }
    Router-->>Client: { data: { user: { name: "山田 太郎" } } }
```

```mermaid
flowchart TD
    Query["@Query user(id: 'u1')"] -->|① ID オブジェクトを返す| UserID["ModelRef&lt;User&gt;<br/>{ id: 'u1' }"]
    UserID -->|② ID から複数プロパティを一括供給| UserSource["User の供給対象プロパティ (@ResolveMultiField)<br/>id, firstName, lastName, $familyNameFirst"]

    UserSource -->|自動公開| FieldFirst["firstName / lastName"]
    UserSource -->|依存宣言して計算| FieldName["@ResolveMultiField name()<br/>→ { name: '山田 太郎' }"]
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
import { type ModelRef, Relation, ResolveMultiField, Resolver } from '@zeltjs/graphql';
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
  author(post: Pick<Post, '$authorId'>): ModelRef<User> {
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
import { type ModelRef, Relation, ResolveMultiField, Resolver } from '@zeltjs/graphql';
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
  author(post: Pick<Post, '$authorId'>): ModelRef<User> {
    return { id: post.$authorId };
  }
}

// @filename: user.resolver.ts
import type { Post } from './models';
import { Relation } from '@zeltjs/graphql';
import { POSTS } from './post.resolver';
import {
  args, type ModelRef, Query, ResolveMultiField, Resolver,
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
  user(input = args(GetUserInput)): ModelRef<User> {
    return { id: input.id };
  }

  @Query()
  users(input = args(GetUsersInput)): readonly ModelRef<User>[] {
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
  @ResolveMultiField()
  name(
    user: Pick<User, 'firstName' | 'lastName' | '$familyNameFirst'>,
  ): Pick<User, 'name'> {
    return { name: user.$familyNameFirst
      ? `${user.lastName} ${user.firstName}`
      : `${user.firstName} ${user.lastName}` };
  }

// ---cut---
  @Relation()
  posts(
    parents: readonly Pick<User, 'id'>[],
  ): ReadonlyMap<User['id'], readonly ModelRef<Post>[]> {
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
import { type ModelRef, Relation, ResolveMultiField, Resolver } from '@zeltjs/graphql';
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
  author(post: Pick<Post, '$authorId'>): ModelRef<User> {
    return { id: post.$authorId };
  }
}

// @filename: src/user.resolver.ts
import type { Post } from './models';
import { Relation } from '@zeltjs/graphql';
import { POSTS } from './post.resolver';
import {
  args, type ModelRef, Query, ResolveMultiField, Resolver,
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
  user(input = args(GetUserInput)): ModelRef<User> {
    return { id: input.id };
  }

  @Query()
  users(input = args(GetUsersInput)): readonly ModelRef<User>[] {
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
  @ResolveMultiField()
  name(
    user: Pick<User, 'firstName' | 'lastName' | '$familyNameFirst'>,
  ): Pick<User, 'name'> {
    return { name: user.$familyNameFirst
      ? `${user.lastName} ${user.firstName}`
      : `${user.firstName} ${user.lastName}` };
  }

  @Relation()
  posts(
    parents: readonly Pick<User, 'id'>[],
  ): ReadonlyMap<User['id'], readonly ModelRef<Post>[]> {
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

## 呼び出し形式（単体・バッチ） {#invocation-modes}

`ResolveMultiField` と `Relation` はすべて統一された規約に従います。**引数の型が配列かどうか** で自動的に単体実行かバッチ実行かが決まります。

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
  args, type ModelRef, Query, ResolveMultiField, Resolver,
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
  user(input = args(GetUserInput)): ModelRef<User> {
    return { id: input.id };
  }

  @Query()
  users(input = args(GetUsersInput)): readonly ModelRef<User>[] {
    return input.ids.map(id => ({ id }));
  }

  // ID の配列を受け取り、複数プロパティの値を一括供給する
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
  @ResolveMultiField()
  name(
    user: Pick<User, 'firstName' | 'lastName' | '$familyNameFirst'>,
  ): Pick<User, 'name'> {
    return { name: user.$familyNameFirst
      ? `${user.lastName} ${user.firstName}`
      : `${user.firstName} ${user.lastName}` };
  }
}
```

単体形式でも同じルートフィールドの配下で同じ ID が現れた場合はキャッシュが再利用されますが、未取得の ID は個別に呼び出されるため、複数 ID の値をまとめて取得できる場合は配列を受け取るバッチ形式を推奨します。

---

## 実行・キャッシュ・契約のルール {#runtime-contract}

Query で `ModelRef<User>` を返すと、Zelt はそのユーザーのフィールドを解決します。`Pick<User, 'id'>` を返した場合、公開されるのは ID だけです。どちらも実行時に返す値は `{ id }` です。移行時はモデルを参照する Query と Relation の戻り値を `ModelRef` に変更します。親の入力と `@ResolveMultiField` の出力には引き続き `Pick` を使います。

同じモデルに複数の `@ResolveMultiField()` を定義できます。`id` 以外の各プロパティは担当するメソッドを1つに決めます。入力の `Pick` で依存先を、出力の `Pick` で提供するフィールドを指定します。1フィールドでもオブジェクトで返します。バッチでは入力に `id` を含め、出力の Map は親の ID をキーにします。Relation は関連先の ID を返します。

Provider の入出力と Relation の入力には `Pick<Model, keys>` を直接書いてください。型エイリアスによって TypeScript から対象モデルを取得できなくなると、コード生成時にエラーになります。Zelt は Provider の戻り値から、出力として宣言したプロパティと、返された場合の照合に使う `id` だけを読み取ります。

- **ID オブジェクトの返却**: モデル参照は、`{ id: input.id }` のように ID をプロパティに持つオブジェクト（`ModelRef<Model>`）を返します。
- **必要な resolver だけを実行**: Zelt は、クライアントが要求したフィールドの resolver だけを呼びます。resolver が `Pick<Model, ...>` で宣言した依存プロパティは、それを解決する `@ResolveMultiField` が先に解決します。要求にも依存にも含まれない resolver は呼ばれません。依存の循環はビルド時エラーです。
- **入力の重複排除**: バッチ形式のメソッドには、重複のない ID 配列が渡されます。
- **ID と存在**: Query や Relation が返した ID は、そのモデルが存在することを意味します。`@ResolveMultiField` は ID に対して `null` を返せません。ID に対応するデータがない場合は throw します。`null` を返すかどうかは、ID を選ぶ Query や Relation が戻り値の型で決めます。
- **Map の整合性**: バッチ形式の戻り値 `ReadonlyMap` は、入力されたすべての ID をキーとして含める必要があります。各値は戻り値の型に従います。非 null のリスト型リレーションに関連先がない場合は空配列を返します。
- **キャッシュのスコープ**: Query・Mutation ともにルートフィールドごとにモデルのキャッシュを分けます。異なるエイリアス間では共有せず、同じレスポンス名に統合された選択では共有します。
- **エラーハンドリング**: 取得失敗や例外は自動でフォールバックされず、GraphQL エラーとして schema の nullability に従って上位へ伝播します。

---

## Schema-first {#schema-first}

Schema-first の生成対象はオブジェクト型と組み込みスカラーです。SDL にカスタムスカラー、列挙型、ユニオン、インターフェース、入力オブジェクトが宣言されている場合、未使用でも実行定義・型ヘルパー・リゾルバ検査コードの生成時にエラーになります。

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
import type { StandardSchemaV1 as $StandardSchemaV1 } from '@zeltjs/graphql';
import { readGraphqlArgs as $readGraphqlArgs, validateGraphqlArgs as $validateGraphqlArgs } from '@zeltjs/graphql';

export const schema = { sdl: "type Query { product(id: ID!): Product }\ntype Product { id: ID!, name: String! }" } as const;

type $Async<T> = PromiseLike<T>;
namespace $Gql {
  export namespace Query {
    export namespace product {
      export type Args = {
    readonly id: string;
  };
      export type Result = $Gql.Product<true> | null;
      export type AsyncResult = $Async<Result>;
      export function args(): Args;
      export function args<Schema extends $StandardSchemaV1<unknown, Args>>(
        schema: Schema,
      ): $StandardSchemaV1.InferOutput<Schema>;
      export function args(schema?: $StandardSchemaV1): Args {
        return schema ? ($validateGraphqlArgs(schema) as Args) : $readGraphqlArgs<Args>();
      }
    }
  }
  export type Product<_$Methods extends boolean = false> = {
    readonly id: string | (_$Methods extends true ? (args: { readonly [key: string]: never }) => string | globalThis.Promise<string> : never);
    readonly name: string | (_$Methods extends true ? (args: { readonly [key: string]: never }) => string | globalThis.Promise<string> : never);
  };
}
export { $Gql as Gql };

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
import type { StandardSchemaV1 as $StandardSchemaV1 } from '@zeltjs/graphql';
import { readGraphqlArgs as $readGraphqlArgs, validateGraphqlArgs as $validateGraphqlArgs } from '@zeltjs/graphql';

export const schema = { sdl: "type Query { product(id: ID!): Product }\ntype Product { id: ID!, name: String! }" } as const;

type $Async<T> = PromiseLike<T>;
namespace $Gql {
  export namespace Query {
    export namespace product {
      export type Args = {
    readonly id: string;
  };
      export type Result = $Gql.Product<true> | null;
      export type AsyncResult = $Async<Result>;
      export function args(): Args;
      export function args<Schema extends $StandardSchemaV1<unknown, Args>>(
        schema: Schema,
      ): $StandardSchemaV1.InferOutput<Schema>;
      export function args(schema?: $StandardSchemaV1): Args {
        return schema ? ($validateGraphqlArgs(schema) as Args) : $readGraphqlArgs<Args>();
      }
    }
  }
  export type Product<_$Methods extends boolean = false> = {
    readonly id: string | (_$Methods extends true ? (args: { readonly [key: string]: never }) => string | globalThis.Promise<string> : never);
    readonly name: string | (_$Methods extends true ? (args: { readonly [key: string]: never }) => string | globalThis.Promise<string> : never);
  };
}
export { $Gql as Gql };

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
import { args, type ModelRef, Query, ResolveMultiField, Resolver } from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });

@Resolver()
export class UserResolver {
  // ① Query は対象の ID のみを返す
  @Query()
  user(input = args(GetUserInput)): ModelRef<User> {
    return { id: input.id };
  }

  // ② 親の ID を受け取って、フィールドの値を個別に解決する
  @ResolveMultiField()
  name(parent: Pick<User, 'id'>): Pick<User, 'name'> {
    return { name: `User ${parent.id}` };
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

`zelt build` または `zelt dev` を実行すると、プラグインがスキーマ解析と `.zelt/prebuilt.ts` への事前コンパイルを自動で行います。

プラットフォームのエントリファイル（`node.ts` 等）では、生成された `zeltPrebuilt` をアダプターに渡します。

```ts
// @filename: src/models.ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
};

// @filename: src/user.resolver.ts
import { args, type ModelRef, Query, ResolveMultiField, Resolver } from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });

@Resolver()
export class UserResolver {
  // ① Query は対象の ID のみを返す
  @Query()
  user(input = args(GetUserInput)): ModelRef<User> {
    return { id: input.id };
  }

  // ② 親の ID を受け取って、フィールドの値を個別に解決する
  @ResolveMultiField()
  name(parent: Pick<User, 'id'>): Pick<User, 'name'> {
    return { name: `User ${parent.id}` };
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
  TypeScript の解析エンジンがモデルの型・供給元・依存関係・リレーションを解析し、最新の manifest と SDL を生成します。
- **起動時**:
  prebuilt entry の存在、エンドポイントの path、リゾルバ名、デコレータの種類、公開フィールド名を検証します。型とリレーションの nullability / 配列を照合する対象は、prebuilt の manifest と SDL です。起動時にはリゾルバの TypeScript 型を再解析しません。型を変更したら prebuilt を再生成し、アプリと一緒にデプロイします。

---

## HTTP 仕様の扱い {#http}

HTTP レベルの処理は `graphql-http`、実行は `graphql-js` に準拠しています。

- **メソッド**: `GET` は Query のみ、`POST` は Query と Mutation を受け付けます。
- **ヘッダー**: `POST` 時の `Content-Type: application/json` をサポートし、`Accept: application/graphql-response+json` に対応しています。
- **ステータスコード**: `application/graphql-response+json` 利用時、構文エラー・検証エラー・変数エラーは HTTP 400、実行結果は HTTP 200 となります。

デフォルトでは、選択された mutation のルートフィールドは最大1個です。フラグメント内のルートフィールドも数えます。
同じレスポンス名にマージされるフィールドは1個、異なるエイリアスは別々に数えます。`@skip` や
`@include` が付いたフィールドも条件に関わらず数えます。`__typename` は mutation フィールドと一緒に取得できます。
上限を超えたリクエストには、リゾルバを実行する前に `GRAPHQL_MUTATION_LIMIT_EXCEEDED` を返します。
複数のルートフィールドを許可するには、対象のエンドポイントを
`graphql({ path, resolvers, allowMultipleMutations: true })` で設定します。

### Persisted Query

HTTP エンドポイントで登録済みの操作だけを許可するには、ID をキー、GraphQL の本文を値とする対応表を渡します。
GraphQL Code Generator が生成する `persisted-documents.json` をそのまま使えます。
クライアントが新しい ID を送信し始める前に、対応表をサーバーにデプロイしてください。

```ts
declare const isProduction: boolean;
declare const resolvers: import('@zeltjs/graphql').GraphqlOptions['resolvers'];
// ---cut---
import { graphql } from '@zeltjs/graphql';

const documents = {
  viewer: 'query Viewer($id: String!) { user(id: $id) { name } }',
  health: 'query Health { __typename }',
};

graphql({
  path: '/graphql',
  resolvers,
  persistedQueries: isProduction ? documents : undefined,
});
```

POST では `{ "documentId": "viewer", "variables": { "id": "1" } }` を送ります。
必須の変数がない Query なら `GET /graphql?documentId=health` でも実行できます。
`viewer` は対応表のキーに置き換えてください。どちらも `operationName` と `variables` を指定できます。
未登録の ID や `query` を含むリクエストには HTTP 400 を返します。
空の対応表を渡すとすべての操作を拒否します。`persistedQueries` を省略するか
`undefined` にすると、通常の GraphQL リクエストを受け付けます。

## Query と Mutation の戻り値

Query は `id` や model 定義がなくても通常の値を返せます。

```ts
import { Query, Resolver } from '@zeltjs/graphql';

@Resolver()
export class StatusResolver {
  @Query()
  health() {
    return { status: true };
  }
}
```

戻り値の型から出力型を生成します。ネストしたオブジェクト・配列・nullable・Promise に対応し、`args(schema)` や `@Query('公開名')` も使えます。Query や Mutation の戻り値が `{ user: ModelRef<User>; snapshot: { id: string } }` なら、`user` だけが model 参照です。nullable なフィールドや多重配列の中でも同じ規則が適用されます。
