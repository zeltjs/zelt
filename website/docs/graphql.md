---
sidebar_label: GraphQL
---

# GraphQL

Zelt's `@zeltjs/graphql` is a GraphQL framework supporting both **Code-first** (generating schemas from TypeScript types) and **Schema-first** (generating type-safe helpers from GraphQL SDL).

The examples use a project with these packages installed:

```bash
pnpm add @zeltjs/core @zeltjs/graphql @zeltjs/adapter-node @zeltjs/validator-valibot graphql valibot
pnpm add -D @zeltjs/cli typescript tsdown @rollup/plugin-swc @swc/core
```

## Mounting Endpoints {#entry-points}

Declare an endpoint using `graphql()`:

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
  // 1. Query returns only the target ID
  @Query()
  user(input = args(GetUserInput)): ModelRef<User> {
    return { id: input.id };
  }

  // 2. Receives parent ID and resolves the field value individually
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

Code-first derives each field from its declared return type. A `ModelRef<Model>` supplies the ID used to resolve the requested fields of that model.

The model type declares public fields and private properties used during resolution. The GraphQL type consists of the TypeScript model properties excluding keys starting with `$`. `@ResolveMultiField` and `@Relation` define how declared model fields are resolved.

![How Zelt calls only the resolvers a request needs](/img/docs/graphql-resolution.en.svg)

### Level 1: Minimal Configuration (`@Query` and `@ResolveMultiField`)

The most fundamental configuration combines `@Query` (which selects target IDs at the root) and `@ResolveMultiField` (which resolves individual field values from that ID).

First, define the model type with a required `id: ID` identity:

```ts
import type { ID } from '@zeltjs/graphql';

export type User = {
  readonly id: ID;
  readonly name: string;
};
```

`ID` is a type exported by `@zeltjs/graphql` that explicitly maps to GraphQL `ID!`. A `string` maps to `String!`, even when the property is named `id`.

`ID<T extends string = string>` exposes a branded string (for example `ID<UserId>`) as GraphQL `ID` while keeping its brand (`ID` is the same as `ID<string>`). Other branded strings and numbers are exposed as `String` and `Float`.

In the resolver, `@Query` returns the target ID, and `@ResolveMultiField` receives the parent ID to produce the field value:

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
  // 1. Query returns only the target ID
  @Query()
  user(input = args(GetUserInput)): ModelRef<User> {
    return { id: input.id };
  }

  // 2. Receives parent ID and resolves the field value individually
  @ResolveMultiField()
  name(parent: Pick<User, 'id'>): Pick<User, 'name'> {
    return { name: `User ${parent.id}` };
  }
}
```

This resolver generates the following GraphQL schema:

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

### Level 2: Consolidating Multiple Fields (`@ResolveMultiField`)

Use `@ResolveMultiField` to resolve several properties together. Its return type `Pick<User, ...>` declares which properties it supplies; `name` is resolved separately by `@ResolveMultiField`.

**`@ResolveMultiField`** solves this by hydrating model source data for batched IDs in a single operation.

#### 1. Expanding the Model and Private Properties (`$`)

Add properties to the model. Properties prefixed with `$` are **private to GraphQL** and are reserved for internal computations or relation IDs:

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

#### 2. Batched Source Hydration with `@ResolveMultiField`

`@ResolveMultiField` receives an array of IDs and supplies model source data all at once:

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
  ['u1', { id: 'u1', firstName: 'Taro', lastName: 'Yamada', $familyNameFirst: true }],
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

  // Receives an array of IDs and supplies source data in a single batch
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

  // Computes derived fields from source data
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

Key benefits:
- **Automatic Field Exposure**: Model properties that do not start with `$` (`firstName`, `lastName`) are exposed as public GraphQL fields automatically.
The second method takes only the properties it needs and returns `{ name }`.

#### Resolution Lifecycle and Dependency Graph

```mermaid
sequenceDiagram
    autonumber
    actor Client as Client
    participant Router as GraphQL Runtime
    participant Query as @Query
    participant Multi as @ResolveMultiField (Source Data)
    participant Field as @ResolveMultiField (Compute)

    Client->>Router: query { user(id: "u1") { name } }
    Router->>Query: user(id: "u1")
    Query-->>Router: { id: "u1" }
    Router->>Multi: values([{ id: "u1" }])
    Multi-->>Router: User source data
    Router->>Field: name(user)
    Field-->>Router: { name: "Yamada Taro" }
    Router-->>Client: { data: { user: { name: "Yamada Taro" } } }
```

```mermaid
flowchart TD
    Query["@Query user(id: 'u1')"] -->|1. Returns ID object| UserID["ModelRef&lt;User&gt;<br/>{ id: 'u1' }"]
    UserID -->|2. Batch-hydrates source data from ID| UserSource["User Source Data (@ResolveMultiField)<br/>id, firstName, lastName, $familyNameFirst"]

    UserSource -->|Automatically exposed| FieldFirst["firstName / lastName"]
    UserSource -->|Declares dependencies and computes| FieldName["@ResolveMultiField name()<br/>→ { name: 'Yamada Taro' }"]
```

---

### Level 3: Connecting Models (`@Relation`)

To connect references between different models (e.g., `User` and `Post`), use **`@Relation`**.

#### 1. Defining the Related Model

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

#### 2. Returning Related Model IDs with `@Relation`

Relation methods take parent properties (`$authorId` or `id`) and return **IDs of the related model**:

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

Declare `readonly posts: readonly Post[]` in `User`, and add this method to `UserResolver`:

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
  ['u1', { id: 'u1', firstName: 'Taro', lastName: 'Yamada', $familyNameFirst: true }],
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

  // Receives an array of IDs and supplies source data in a single batch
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

  // Computes derived fields from source data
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

Register both resolvers in the endpoint. Update `src/app.ts` as follows:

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
  ['u1', { id: 'u1', firstName: 'Taro', lastName: 'Yamada', $familyNameFirst: true }],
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

  // Receives an array of IDs and supplies source data in a single batch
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

  // Computes derived fields from source data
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

#### Nested Query Execution and Cached Reuse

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
    Q["1. Query.users returns IDs ['u1', 'u2']"]
    M1["2. User provider batch-fetches source data for 'u1' and 'u2'"]
    F1["3. Compute name & batch-query posts for both users"]
    M2["4. Post provider batch-fetches source data for all post IDs"]
    R["5. Post.author extracts user ID from $authorId"]
    Reuse["6. Author matches 'u1'/'u2': reuse cached data (fetch only novel IDs)"]
    Resp["7. Assemble client response"]

    Q --> M1 --> F1 --> M2 --> R --> Reuse --> Resp
```

Relations return target model IDs. A batch `@ResolveMultiField` can supply properties for multiple IDs together, without manual DataLoader management.

---

## Invocation Modes: Single and Batch {#invocation-modes}

`ResolveMultiField` and `Relation` share a consistent calling convention. **Whether the parent parameter is an array** determines single vs. batch execution:

| Mode | Parent Parameter | Return Type | Invocation Behavior |
| --- | --- | --- | --- |
| **Single** | `Pick<Model, ...>` | `Result` / `Promise<Result>` | Called once per parent instance |
| **Batch** | `readonly Pick<Model, ...>[]` | `ReadonlyMap<ID, Result>` / `Promise<...>` | Called once with an array of all parent instances |

No extra decorator options are required.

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
  ['u1', { id: 'u1', firstName: 'Taro', lastName: 'Yamada', $familyNameFirst: true }],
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

  // Receives an array of IDs and supplies source data in a single batch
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
  // Computes derived fields from source data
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

Single-item mode deduplicates identical IDs under each root field, but distinct IDs trigger separate calls. When values for multiple IDs can be fetched together, the array-based batch mode is recommended.

---

## Runtime Rules, Caching, and Contracts {#runtime-contract}

A query returning `ModelRef<User>` starts field resolution for that user. A query returning `Pick<User, 'id'>` exposes only the ID. Both return `{ id }` at runtime. When migrating, change model query and relation results to `ModelRef`. Keep `Pick` for parent inputs and the properties supplied by `@ResolveMultiField`.

Each model property other than `id` has one supplier. Any number of `@ResolveMultiField()` methods may serve the same model. The input `Pick` selects dependencies and the output `Pick` selects the fields supplied, even for one field. Batch inputs include `id` and the output Map uses the parent ID as its key. A relation returns the related model’s ID.

Write `Pick<Model, keys>` directly for provider inputs and results and for relation inputs. If an alias hides the target model from TypeScript, code generation fails. At runtime, Zelt reads only declared outputs and checks the returned ID when present.

- **ID Objects**: Return each model reference as an object containing its ID (`ModelRef<Model>`), e.g. `{ id: input.id }`.
- **On-demand execution**: Zelt calls only the resolvers of the fields a client requests. The properties a resolver declares with `Pick<Model, ...>` are resolved first by the `@ResolveMultiField` that resolves them. A resolver that is neither requested nor depended on is not called. A dependency cycle is a build error.
- **Deduplication**: Batch methods receive deduplicated arrays of IDs.
- **IDs and existence**: An ID returned by a Query or Relation means the model exists. `@ResolveMultiField` cannot return `null` for an ID; when no data exists for an ID, throw. Only the Query or Relation that selects IDs decides `null`, through its own return type.
- **Map Integrity**: Return `ReadonlyMap` must include every input ID as a key. Each value must follow the declared result type. Return an empty array when a non-null list relation has no targets.
- **Cache Scope**: Each query or mutation root field has its own model cache. Different root aliases use separate caches. Selections merged under the same response key share a cache.
- **Error Handling**: Failures propagate as GraphQL errors according to schema nullability.

---

## Schema-First {#schema-first}

Schema-first generation supports object types and built-in scalars. The runtime manifest, typed helpers, and resolver checks all reject SDL that declares custom scalars, enums, unions, interfaces, or input objects, even when unused.

When starting from GraphQL SDL, use Schema-First mode:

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

`zelt build` also generates Schema-first resolver-checks files, but does not run TypeScript type checking. After generation, include those files in `tsconfig.json` and run `tsc --noEmit` to validate the resolvers against the SDL.

This generates the typed helper `Gql` and the `schema` export:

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

Mount `schema` in `graphql()`:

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

## Build Flow and Configuration {#build-flow}

Register `graphqlPlugin()` in `zelt.config.ts`:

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
  // 1. Query returns only the target ID
  @Query()
  user(input = args(GetUserInput)): ModelRef<User> {
    return { id: input.id };
  }

  // 2. Receives parent ID and resolves the field value individually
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

Configure decorator transformation for the Node build in `tsdown.config.ts`:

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

Running `zelt build` or `zelt dev` automatically analyzes schemas and emits precompiled artifacts to `.zelt/prebuilt.ts`.

In your platform entry file (`node.ts`, etc.), pass the generated `zeltPrebuilt` into the adapter:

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
  // 1. Query returns only the target ID
  @Query()
  user(input = args(GetUserInput)): ModelRef<User> {
    return { id: input.id };
  }

  // 2. Receives parent ID and resolves the field value individually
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

## Scope and Prebuilt Verification {#current-limitations}

GraphQL requires a prebuilt module generated at build time. If prebuilt artifacts or endpoint entries are missing, startup throws immediately to fail fast.

- **Build Time (`zelt build` / `zelt dev`)**: TypeScript analysis engine inspects model types, providers, field dependencies, and relations to generate the manifest and SDL.
- **Runtime Startup**: Validates prebuilt entries, endpoint paths, resolver names, decorator types, and exposed field names. Type and relation nullability/list checks compare the prebuilt manifest with the SDL; startup does not re-analyze the resolver TypeScript types. Regenerate prebuilt output after type changes and deploy it with the application.

---

## HTTP Protocol Details {#http}

HTTP transport conforms to `graphql-http` and execution is powered by `graphql-js`:

- **Methods**: `GET` accepts queries; `POST` accepts queries and mutations.
- **Headers**: Supports `Content-Type: application/json` and `Accept: application/graphql-response+json`.
- **Status Codes**: When using `application/graphql-response+json`, syntax errors, validation errors, and variable errors return HTTP 400; execution results return HTTP 200.

By default, the selected mutation operation may request at most one root mutation
field. Fields selected through fragments count. Fields merged under the same
response name count once, different aliases count separately, and fields with
`@skip` or `@include` count regardless of their conditions. `__typename` is
allowed alongside a mutation field. Requests over the limit return
`GRAPHQL_MUTATION_LIMIT_EXCEEDED` before running any resolver. Set
`allowMultipleMutations: true` in `graphql({ path, resolvers, allowMultipleMutations: true })`
to allow multiple root mutation fields on that endpoint.

### Persisted queries

Pass a map of document IDs to GraphQL source strings to restrict an HTTP endpoint
to registered documents. You can use GraphQL Code Generator's `persisted-documents.json`
directly. Deploy the map with the server before clients start sending new IDs.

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

Send `{ "documentId": "viewer", "variables": { "id": "1" } }` by POST or
`GET /graphql?documentId=health` for a query without required variables.
Use the actual key from the map in place of `viewer`. Both methods support
`operationName` and `variables`. Unknown IDs and requests containing `query`
return HTTP 400. An empty map blocks all operations. Omit `persistedQueries`
or set it to `undefined` to accept regular GraphQL requests.

## Query and mutation results

A query can return ordinary data without an `id` or a model declaration.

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

The return type determines the output type, including supported nested objects, arrays, nullable values, and Promises. Use `args(schema)` for arguments and `@Query('fieldName')` for an explicit field name. In a query or mutation result such as `{ user: ModelRef<User>; snapshot: { id: string } }`, only `user` starts model resolution. The same rule applies inside nullable fields and nested lists.
