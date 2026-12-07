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
**`@Query` は対象の ID（`Pick<Model, 'id'>`）を返し、`@ResolveField` はその ID からフィールドの値を解決する** という原則に基づいています。

- Model 型を宣言
- `@Query` でModelの ID / ID List を返す
- `@ResolveField` で ID から実データを解決して返す

が基本の流れとなります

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
- **ID オブジェクトの返却**: Query や Relation は、`{ id: input.id }` のように ID をプロパティに持つオブジェクト（`Pick<Model, 'id'>`）を返します。
- **必要な resolver だけを実行**: Zelt は、クライアントが要求したフィールドの resolver だけを呼びます。resolver が `Pick<Model, ...>` で宣言した依存プロパティは、それを解決する `@ResolveMultiField` または `@ResolveField` が先に解決します。要求にも依存にも含まれない resolver は呼ばれません。依存の循環はビルド時エラーです。
- **入力の重複排除**: バッチ形式のメソッドには、重複のない ID 配列が渡されます。
- **ID と存在**: Query や Relation が返した ID は、そのモデルが存在することを意味します。`@ResolveMultiField` は ID に対して `null` を返せません。ID に対応するデータがない場合は throw します。`null` を返すかどうかは、ID を選ぶ Query や Relation が戻り値の型で決めます。
- **Map の整合性**: バッチ形式の戻り値 `ReadonlyMap` は、入力されたすべての ID をキーとして含める必要があります。各値は戻り値の型に従います。非 null のリスト型リレーションに関連先がない場合は空配列を返します。
- **キャッシュのスコープ**: 取得データは **1 回の GraphQL operation 内でのみ共有** されます。別リクエストや別認可コンテキストへ漏洩することはありません。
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
  TypeScript の解析エンジンがモデルの型・供給元・依存関係・リレーションを解析し、最新の manifest と SDL を生成します。
- **起動時**:
  prebuilt entry の存在、エンドポイントの path、リゾルバ名、デコレータの種類、公開フィールド名を検証します。型とリレーションの nullability / 配列を照合する対象は、prebuilt の manifest と SDL です。起動時にはリゾルバの TypeScript 型を再解析しません。型を変更したら prebuilt を再生成し、アプリと一緒にデプロイします。

---

## HTTP 仕様の扱い {#http}

HTTP レベルの処理は `graphql-http`、実行は `graphql-js` に準拠しています。

- **メソッド**: `GET` は Query のみ、`POST` は Query と Mutation を受け付けます。
- **ヘッダー**: `POST` 時の `Content-Type: application/json` をサポートし、`Accept: application/graphql-response+json` に対応しています。
- **ステータスコード**: `application/graphql-response+json` 利用時、構文エラー・検証エラー・変数エラーは HTTP 400、実行結果は HTTP 200 となります。

## model と連携しない Query

`@QueryData()` は戻り値をそのまま公開します。`id` や model 定義は不要です。

```ts
import { QueryData, Resolver } from '@zeltjs/graphql';

@Resolver()
export class StatusResolver {
  @QueryData()
  health() {
    return { status: true };
  }
}
```

戻り値の型から出力型を生成します。ネストしたオブジェクト・配列・nullable・Promise に対応し、`args(schema)` や `@QueryData('公開名')` も使えます。戻り値に `id` があっても model 参照には変換しません。同じ Resolver に model を解決する `@Query()` と併記できます。

## 出力型の名前 {#output-type-names}

GraphQL の出力型の名前は、元になった TypeScript の型から決まります。model ではない戻り値の型からたどれる、すべての型が対象です。

- **宣言された型**（type alias・interface・class）は、どこに現れても自分の名前を使います。1 つの TypeScript の型は 1 つの GraphQL 型になります。`Owner.user: User` は `User` です。
- **ジェネリック型**は、型引数の名前を宣言順に後ろへ付けます。`Page<User>` は `PageUser`、`Result<User, NotFound>` は `ResultUserNotFound` です。具体化した型に付けた alias は、それ自体が宣言された型です。`type UserPage = Page<User>` は `UserPage` になります。
- **インラインのオブジェクト型**と**文字列リテラルのユニオン**（enum）は、そこへ至る経路から名前を決めます。`Order` のプロパティ `shipping` は `OrderShipping`、ルートのインライン戻り値は `<フィールド名>Payload` です。ルートのフィールドや `@ResolveField()` が alias のまま返す文字列リテラルのユニオンは、宣言された型と同じく alias から名前を決めます。`type Flag<T extends string> = T | 'none'` を `Flag<'on'>` として返すと enum `FlagOn` になります。

型引数は次の名前になります。

| 型引数 | 名前 |
| --- | --- |
| 宣言された型 | その GraphQL 名（`Page<User>` は `PageUser`） |
| `string`・`number`・`boolean` | `String`・`Float`・`Boolean` |
| 文字列リテラル | 英数字の部分を PascalCase にしたもの（`'low_stock'` は `LowStock`） |
| 0 以上の整数リテラル | その数字（`404` は `404`） |
| `true`・`false` | `True`・`False` |
| `T[]` | `T` の名前 + `List` |
| `T \| null`・`T \| undefined` | `T` の名前 + `OrNull`（`boolean \| null` は `BooleanOrNull`） |

これ以外の型引数はビルドエラーです。インラインのオブジェクト、alias のないユニオン（`Record<'a' | 'b', T>`・`Pick<T, 'a' | 'b'>`・`Omit<T, 'a' | 'b'>` のキーを含む）、負の数や小数のリテラル、英数字を含まない文字列リテラル、ジェネリックなリゾルバクラスやメソッドの型パラメータが該当します。型引数に名前のある型を宣言して渡すか、具体化した型全体に alias を付けてください。`type Contact = Pick<Account, 'email' | 'plan'>` は `Contact` になります。

異なる TypeScript の型が 1 つの GraphQL 型にまとめられることはありません。別々のモジュールで宣言した 2 つの `User` のように同じ名前になる場合は、両方の宣言位置を示してビルドが失敗します。どちらかの名前を変えてください。ジェネリックな関数やクラスの中で宣言した型は、具体化のたびに別の型になります。モジュールの直下で宣言し、型を型引数として渡してください。`Query`、`Mutation`、`Subscription` という名前は GraphQL がルート型のために予約しているため、この名前の型もビルドエラーです。型の名前を変えるか、`interface Plan extends Subscription {}` を宣言してそちらを返してください。単なる alias（`type Plan = Subscription`）では名前が `Subscription` のままです。

宣言された型は 1 回だけ定義され、直接でも別の型を経由しても自分自身を参照できます。`type Category = { name: string; children: Category[] }` は `children: [Category!]!` を公開します。`type Deep<T> = { next: Deep<T[]> }` のように、階層ごとに新しい型引数を自分自身へ渡すジェネリック型は終わりがないため、ビルドエラーです。`type Matrix = Matrix[]` のように自分自身のリストである型も同じです。`interface Holder { node: { children: Holder['node'][] } }` の `node` のように、名前のないオブジェクト型が自分自身を含む場合も、参照先の名前がないのでビルドエラーです。その型を単独の型として宣言してください。

文字列リテラルのユニオンは enum になり、値はリテラルを大文字のスネークケースにしたものです。値は、ユニオンを書いた順に関係なく、アルファベット順に並びます。1 つの enum の 2 つのリテラルが同じ値になる場合（`'foo'` と `'Foo'` はどちらも `FOO`）、1 つの enum 名が異なるリテラルの集合を指す場合、enum がリストのリストの中にある場合は、ビルドが失敗します。

ビルドは、生成した SDL を GraphQL スキーマとして検証します。`Query` のフィールドがないスキーマと、名前が `__` で始まるプロパティはビルドエラーです。

### ユニオン

2 つ以上のオブジェクト型のユニオンは GraphQL の union になります。ユニオンは type alias として宣言し、各メンバーも名前のある型として宣言します。戻り値に `Cat | Dog` を直接書くとビルドエラーです。

```ts
import { QueryData, Resolver } from '@zeltjs/graphql';

type Success<T> = { readonly type: 'Success'; readonly value: T };
type Failure<E> = { readonly type: 'Failure'; readonly error: E };
type Result<T, E> = Success<T> | Failure<E>;

type User = { readonly id: string; readonly name: string };
type NotFound = { readonly message: string };

@Resolver()
export class UserLookupResolver {
  @QueryData()
  lookup(): Promise<Result<User, NotFound>> {
    return Promise.resolve({ type: 'Success', value: { id: '1', name: 'Ada' } });
  }
}
```

```graphql
type Query {
  lookup: ResultUserNotFound!
}

type SuccessUser {
  type: String!
  value: User!
}

type User {
  id: String!
  name: String!
}

type FailureNotFound {
  type: String!
  error: NotFound!
}

type NotFound {
  message: String!
}

union ResultUserNotFound = FailureNotFound | SuccessUser
```

名前は `Promise`、`Promise` の alias、`| null`、配列、省略可能なプロパティ、推論された戻り値の型を通しても保たれます。`type UserLookup = Result<User, NotFound>` のように具体化した型へ alias を付けると、union の名前は `UserLookup` になります。nullable な型は、`null` と `undefined` を除いた部分がそれ自体ユニオンであるときに限り、その部分の alias を名前に使います。`type MaybePet = Pet | null` は union `Pet` になり、さらに外側の alias である `type OptionalPet = MaybePet | undefined` は、別の union `OptionalPet` になります。`type NullablePet = Cat | Dog | null` のように alias 自身のメンバーに `null` がある場合は union `NullablePet` になり、そこへ `| undefined` や省略可能なプロパティが加わっても同じです。union のメンバーは名前のコードユニット順に並ぶため、大文字が小文字より先になります。1 つのジェネリック型を具体化したメンバーどうしは、型引数の順に並びます。

実行時は、識別用のフィールドがすべて戻り値自身のプロパティとして存在するメンバーを選びます。該当するメンバーがちょうど 1 つでなければ、リクエストは失敗します。メンバーの識別用フィールドは、getter ではない必須プロパティです。あるメンバーの値が別のメンバーにも該当しうる場合、ビルドが失敗します。別のメンバーの識別用フィールドがすべて、最初のメンバーが必須または省略可能として宣言するプロパティである場合です。`{ radius: number; side?: number } | { side: number }` は、`{ radius: 1, side: 2 }` が両方に該当するためビルドエラーになります。ビルドが見るのは宣言されたプロパティだけです。TypeScript は、型が宣言するより多くのプロパティを持つ値も受け入れます。いったん変数に代入したオブジェクトや、サブクラスのインスタンスがそうです。あるメンバーの値が別のメンバーの識別用フィールドもすべて持っていると両方に該当し、そのリクエストは失敗します。`kind: 'paid'` のような判別用リテラルの値でメンバーを決める機能は未実装なので、そうしたリテラルだけが異なるメンバーはビルドエラーになります。

model ではない `@ResolveField()` の親は、query・mutation・フィールドのいずれかが返すオブジェクト型を、そのフィールドと同じ書き方で指定します。`Page<User>` と `type UserPage = Page<User>` は別々の GraphQL 型なので、親を `Page<User>` にしても `UserPage` にフィールドは追加されません。ユニオンは親にできません。

### カスタムスカラー

カスタムスカラーは 3 つの手順で使います。宣言し、`GqlOutput` で型を作り、エンドポイントに登録します。

```ts
import type { GqlOutput } from '@zeltjs/graphql';
import { gqlScalar, graphql, Query, Resolver } from '@zeltjs/graphql';

export const MoneyScalar = gqlScalar('Money', {
  serialize: (value: { readonly cents: number }) => value.cents,
});

export type Money = GqlOutput<typeof MoneyScalar>;

@Resolver()
class StorefrontResolver {
  @Query()
  subtotal(): Money {
    return { cents: 1299 };
  }
}

graphql({ path: '/graphql', resolvers: [StorefrontResolver], scalars: [MoneyScalar] });
```

規則は 2 つです。

- **TypeScript から見た型が `GqlOutput<typeof Scalar>` のままであれば、そのフィールドはスカラーとして公開されます。** 型がそこに届くまでの経路は問いません。戻り値の注釈、推論された戻り値、プロパティ、alias の alias、`Money | null`、型引数（`Page<Money>`、`Result<Money, NotFound>`）、mapped type、交差型のどれでも同じです。`price as string`、文字列の連結、プロパティの型を置き換える mapped type のように、TypeScript 自身が素の値の型にする場合は、素の型として公開されます。
- **型で使うスカラーは、すべて `scalars` に登録します。** 登録がないスカラーはビルドエラーになり、エラーはフィールドとスカラーの名前を示します。値がどのスカラーかは型が示し、その値を直列化する codec はエンドポイントが持ちます。リゾルバをエンドポイントに渡すのと同じです。

`GqlOutput` は、スカラーの値の型に、スカラーの名前と値の型を持つ省略可能な目印のプロパティを足した型です。エディタでは `Money` が `{ readonly cents: number; } & { __zeltGraphqlScalar?: GqlScalarMark<"Money", { readonly cents: number; }>; }` と表示されます。ビルドは TypeScript が解決した型からこの目印を読みます。目印のプロパティ自体は公開されません。

- 目印は省略可能なので、値の型の素の値は `Money` に代入できます。名前の違う 2 つのスカラーの値は、相互に代入できません。
- `gqlScalar` が返すものがスカラーです。ヘルパー関数で作っても、codec を変数で渡しても、export していなくても、パッケージが配るものでも構いません。import して登録してください。
- `scalars` に登録できるスカラーは、名前ごとに 1 つです。同じ名前を 2 つ登録するとエラーになります。登録したスカラーをどの型も使っていない場合は、スキーマに公開されず、エラーにもなりません。
- スカラーは名前で区別します。ある名前の値は、その名前で登録されたスカラーが直列化します。`product-id` と `ProductId` のように GraphQL の名前が同じになる 2 つの名前は別々のスカラーです。一方で印を付けた値は、エンドポイントがもう一方を登録しているとビルドエラーです。登録された codec の値の型と、目印が持つ値の型は比べません。目印が持つ値の型は、別々のスカラーに同じ名前が付いていないかを確かめるためだけに使います。公開される型が 1 つの名前で使っている値の型の中に、相互に代入できない組があると、1 つの codec ではすべてを扱えないので、ビルドが失敗します。エラーはその名前の値の型をすべて示します。相互に代入できる値の型は、同じものとして扱います。比べるのは、スキーマに公開される型だけです。
- 組み込みのスカラー、スキーマのオブジェクト型・enum・union と同じ名前のスカラーはビルドエラーです。
- 目印の付いた型は、スカラーが直列化できる値である間、スカラーとして公開されます。条件は 2 つです。スカラーの値の型に代入できること。型のオブジェクトのメンバーが、値の型が受け取らないプロパティを宣言していないこと。値の型が受け取るのは、宣言しているプロパティ、文字列の索引シグネチャがあればすべてのプロパティ（`Record<string, string>` は `id` を受け取ります）、数値の索引シグネチャがあれば数値の名前のプロパティです。union の値の型の一部はこの条件を満たします。たとえば JSON の値を `typeof value === 'string'` で絞り込んだ型です。`Readonly<Money>` も `Money` のままです。
- オブジェクトの spread、交差型、interface でオブジェクトの値にプロパティを足した型は、目印が残っていても、足したプロパティをスカラーが落としてしまいます。この型はビルドエラーです。スカラーの値をプロパティに持つ型を宣言してください。`Partial<Money>` や `Omit<Money, 'cents'>` のように値の型に代入できなくなった型も、ビルドエラーです。
- deep readonly の utility のように、ネストしたプロパティにも適用する mapped type は、スカラーの値にも適用されます。値がオブジェクトのスカラーは、utility が関数をそのまま残す場合（`T extends (...args: never[]) => unknown ? T : ...`）はスカラーのままです。関数も写像する utility と deep な `Partial` は目印を書き換えるので、ビルドエラーです。値がプリミティブのスカラーと `ID` は、`T extends object` で判定する utility の下ではビルドエラーです。TypeScript が目印の付いたプリミティブをオブジェクトとして写像するためです。utility がプリミティブの値をそのまま残すようにするか、スカラーの値をその型の外に置いてください。
- プリミティブの値の brand は、スカラーの値の型が何であっても保たれます。`Sku & { __brand: true }` は `Sku` です。値の型が brand 付きの string であるスカラーに、さらに brand を重ねることもできます。プリミティブは実行時にプロパティを持てないので、brand を足しても、スカラーが落とすデータはありません。
- 読み取れない目印は、その型を公開する場所でビルドエラーになり、エラーはフィールドを示します。使っていない引数のように、スキーマに公開されない場所にだけ書かれた型は、何も起こしません。目印のエラーも出さず、同じ名前のほかの値の型とも比べません。
- 1 つの値が持てるスカラーは 1 つです。`ID<Sku>` と、2 つのスカラーの値の交差型はビルドエラーです。
- 別々のスカラーの union と、スカラーと他の型の union はビルドエラーです。`Money | null` は nullable な `Money` です。値の型に `null` を含むスカラーも nullable になります。
- 値の型は具体的な型にします。`any` は目印を吸収するのでビルドエラーになり、`unknown` に目印を付けた型にはオブジェクトしか代入できません。JSON の値の union のように値の型を宣言してください。
- `ID` も同じ方法で読みます。`ID` と `ID<UserId>` は、model だけでなくリゾルバの戻り値でも `ID` として公開されます。`ID` は組み込みなので登録しません。
- ビルドは、目印の付いた型から公開したスカラーの名前を、manifest の `scalarNames` に書きます。起動時には、そこに挙がったスカラーにだけ、登録された codec を取り付けます。挙がったスカラーが登録されていなければ、`scalars` を渡していてもいなくても、起動に失敗します。登録したスカラーの名前が変わると、prebuilt は古いものとして扱われます。
- schema-first のエンドポイントはカスタムスカラーに対応していません。`zelt graphql codegen` はフィールドでカスタムスカラーを使うスキーマを拒否し、`graphql()` に `schema` と `scalars` の両方を渡すとエラーになります。schema-first の manifest はスカラーを挙げないので、起動時に登録と照合するスカラーはありません。
- `@zeltjs/graphql/codegen` のうちリゾルバを受け取るビルド用の関数は、オプションでスカラーを受け取ります（`generateSdlForResolvers(resolvers, { scalars })`）。

### 名前の移行

アップグレード後は prebuilt を再生成し、クライアントの operation を更新してください。

- ネストした宣言済みの型は、経路からの名前を使わなくなりました。`OwnerUser` は `User` になります。ジェネリック型の中（`PageItems` は `User`）やインラインの戻り値の中（`FPayloadUser` は `User`）にネストした型も同じです。
- ジェネリック型には型引数が付きます。`Page` は `PageUser` に、`Partial<User>` は `PartialUser` に、`Result` の union は `ResultUserNotFound`（メンバーは `SuccessUser` と `FailureNotFound`）になります。
- 宣言された戻り値の型は、常に自分の名前を使います。基底クラスから継承したメソッドの戻り値は `<フィールド名>Payload` でしたが、宣言された名前になります。推論されたインラインオブジェクトの戻り値は `Object` でしたが、ルートでは `<フィールド名>Payload`、`@ResolveField()` では `<親の名前><フィールド名>` になります。
- enum の値はアルファベット順に並ぶようになりました。以前はコンパイラがリテラルに出会った順で、ビルドごとに変わることがありました。
- enum の名前は 3 か所で変わります。ルートフィールドが返す TypeScript の `enum` は最初のメンバーの名前でしたが、enum の名前になります。ルートの `State | null` は、直接書いても `type MaybeState = State | null` と書いても `State` になります。ジェネリック型の中の enum は、ジェネリック型の新しい名前に従います（`PageItems` は `PageStateItems`）。
- union のメンバーは名前のコードユニット順に並び、1 つのジェネリック型を具体化したメンバーどうしは型引数の順に並びます。
- カスタムスカラーは、注釈ではなく型から読み、エンドポイントに登録するようになりました。スカラーは `gqlScalar('ProductId', { serialize: (value: string) => value })` と宣言します。名前はリテラル型として推論され、値の型は型引数ではなく codec の引数に書きます。以前の `gqlScalar<string>('ProductId', ...)` はコンパイルできません。`GqlScalar` の型引数は名前と値の型です（`GqlScalar<'ProductId', string>`）。
- 型で使うスカラーは、すべてエンドポイントに渡します（`graphql({ path, resolvers, scalars: [ProductIdScalar] })`）。ビルドは、スカラーを宣言しているモジュールを探さなくなりました。登録がないスカラーはビルドエラーです。`generateSdlForResolvers`・`generateGraphqlRuntimeForResolvers`・`createGraphqlExecutor`・`executeGraphqlRequest` はオプションで `scalars` を受け取り、`computeGraphqlPrebuiltHash` は第 3 引数で受け取ります。executor は、manifest が `scalarNames` に挙げたスカラーがすべて `scalars` の中にあることを求めます。`scalars` を省略すると、何も登録していないものとして扱います。code-first の manifest は公開するカスタムスカラーを挙げます。schema-first の manifest は何も挙げません。
- `GqlOutput<typeof Scalar>` は `string & { __zeltGraphqlScalar?: GqlScalarMark<"ProductId", string>; }` になり、エディタにもこの形で表示されます。素の値は引き続き代入できますが、あるスカラーの値を別の名前のスカラーに代入することはできなくなりました。
- 値の型が `any` のスカラーはビルドエラーになり、値の型が `unknown` のスカラーにはオブジェクトしか代入できません。値の型を宣言してください。
- `graphqlPlugin()` とビルド用の関数の `scalarResolver` オプションは廃止しました。生成されるランタイムのモジュールはデータだけになりました。アプリケーションのモジュールを import しなくなり、manifest の `scalarRefs` と `scalars` はなくなりました。代わりに、公開するカスタムスカラーの名前を `scalarNames` に持ちます。この変更より前に生成した prebuilt はすべて古いものとして扱われるので、`zelt build` を実行し直してください。
- スカラーの元の型を公開していたフィールドは、スカラーを公開します。型引数（`ResultCentsValueNotFound` は `ResultCentsNotFound`）、ジェネリックな alias、キーを変える mapped type、推論された戻り値など、型が保たれるすべての場所が該当します。元のオブジェクト型（`PricedAmount`・`InvoiceLines`）を公開していたフィールドも、スカラーを公開します。
- リゾルバの戻り値の `id: ID` は `String!` でしたが、`ID!` になります。
- スカラーのオブジェクトの値にプロパティを足した型と、スカラーの値の型に代入できなくなった型は、ビルドエラーです。同じスカラー名の値の型の中に、相互に代入できない組がある場合もビルドエラーです。
- 再帰する型と、10 階層を超えてネストした型はビルドエラーでしたが、ビルドできるようになりました。
- `Pick<T, 'a' | 'b'>` や `Omit<T, 'a' | 'b'>` を型とするプロパティは、経路から名前を決めていましたが、キーのユニオンに名前がないためビルドエラーになります。型に alias を付けてください。`Record<'a' | 'b', T>` も同じです。
- 次のものは、まとめられたり壊れた出力になったりせず、ビルドエラーになります。alias のない union、別モジュールの同名の型、同じ経路名になる 2 つの異なるインラインオブジェクト型、あるメンバーの値が別のメンバーにも該当しうる union、親がユニオンまたはどのフィールドも返さない型である `@ResolveField()`、名前のない型引数、リゾルバクラスやメソッドの型パラメータ、同じ値になる enum のリテラル、リストのリストの中の enum、`Query` のフィールドがないスキーマ。
