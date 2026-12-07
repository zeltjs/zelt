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
import { args, Query, ResolveField, Resolver } from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });

@Resolver()
export class UserResolver {
  // 1. Query returns only the target ID
  @Query()
  user(input = args(GetUserInput)): Pick<User, 'id'> {
    return { id: input.id };
  }

  // 2. Receives parent ID and resolves the field value individually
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

In Zelt's Code-first, **`@Query` must only return target IDs (`Pick<Model, 'id'>`)**. From this foundation, target selection and field resolution progress step by step.

The model type declares public fields and private properties used during resolution. The GraphQL type consists of the TypeScript model properties excluding keys starting with `$`. `@ResolveField` and `@Relation` define how declared model fields are resolved.

![How Zelt calls only the resolvers a request needs](/img/docs/graphql-resolution.en.svg)

### Level 1: Minimal Configuration (`@Query` and `@ResolveField`)

The most fundamental configuration combines `@Query` (which selects target IDs at the root) and `@ResolveField` (which resolves individual field values from that ID).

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

In the resolver, `@Query` returns the target ID, and `@ResolveField` receives the parent ID to produce the field value:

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
  // 1. Query returns only the target ID
  @Query()
  user(input = args(GetUserInput)): Pick<User, 'id'> {
    return { id: input.id };
  }

  // 2. Receives parent ID and resolves the field value individually
  @ResolveField()
  name(parent: Pick<User, 'id'>): User['name'] {
    return `User ${parent.id}`;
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

Use `@ResolveMultiField` to resolve several properties together. Its return type `Pick<User, ...>` declares which properties it supplies; `name` is resolved separately by `@ResolveField`.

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
  args, Query, ResolveField, ResolveMultiField, Resolver,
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
  user(input = args(GetUserInput)): Pick<User, 'id'> {
    return { id: input.id };
  }

  @Query()
  users(input = args(GetUsersInput)): readonly Pick<User, 'id'>[] {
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

Key benefits:
- **Automatic Field Exposure**: Model properties that do not start with `$` (`firstName`, `lastName`) are exposed as public GraphQL fields automatically.
- **Dedicated Computed Fields**: `@ResolveField` is now used purely for fields derived from source data (`name`). Specifying `Pick<User, ...>` declares exact dependencies on required properties.

#### Resolution Lifecycle and Dependency Graph

```mermaid
sequenceDiagram
    autonumber
    actor Client as Client
    participant Router as GraphQL Runtime
    participant Query as @Query
    participant Multi as @ResolveMultiField (Source Data)
    participant Field as @ResolveField (Compute)

    Client->>Router: query { user(id: "u1") { name } }
    Router->>Query: user(id: "u1")
    Query-->>Router: { id: "u1" }
    Router->>Multi: values([{ id: "u1" }])
    Multi-->>Router: User source data
    Router->>Field: name(user)
    Field-->>Router: "Yamada Taro"
    Router-->>Client: { data: { user: { name: "Yamada Taro" } } }
```

```mermaid
flowchart TD
    Query["@Query user(id: 'u1')"] -->|1. Returns ID object| UserID["Pick&lt;User, 'id'&gt;<br/>{ id: 'u1' }"]
    UserID -->|2. Batch-hydrates source data from ID| UserSource["User Source Data (@ResolveMultiField)<br/>id, firstName, lastName, $familyNameFirst"]

    UserSource -->|Automatically exposed| FieldFirst["firstName / lastName"]
    UserSource -->|Declares dependencies and computes| FieldName["@ResolveField name()<br/>→ 'Yamada Taro'"]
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
  ['u1', { id: 'u1', firstName: 'Taro', lastName: 'Yamada', $familyNameFirst: true }],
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
  ['u1', { id: 'u1', firstName: 'Taro', lastName: 'Yamada', $familyNameFirst: true }],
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

`ResolveMultiField`, `Relation`, and `ResolveField` share a consistent calling convention. **Whether the parent parameter is an array** determines single vs. batch execution:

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
  args, Query, ResolveField, ResolveMultiField, Resolver,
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
  user(input = args(GetUserInput)): Pick<User, 'id'> {
    return { id: input.id };
  }

  @Query()
  users(input = args(GetUsersInput)): readonly Pick<User, 'id'>[] {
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

Single-item mode deduplicates identical IDs within an operation, but distinct IDs trigger separate calls. When values for multiple IDs can be fetched together, the array-based batch mode is recommended.

---

## Runtime Rules, Caching, and Contracts {#runtime-contract}

- **Model declarations and resolution**: Declare public fields in the model type. Each property is supplied by `@ResolveMultiField` or resolved by a corresponding `@ResolveField` or `@Relation`. Undeclared fields, missing or duplicate resolutions, and mismatched declared and returned types are build errors. `@ResolveMultiField` is unnecessary when fields can be resolved using only the ID.
- **ID Objects**: Query and Relation methods return objects containing IDs (`Pick<Model, 'id'>`), e.g. `{ id: input.id }`.
- **On-demand execution**: Zelt calls only the resolvers of the fields a client requests. The properties a resolver declares with `Pick<Model, ...>` are resolved first by the `@ResolveMultiField` or `@ResolveField` that resolves them. A resolver that is neither requested nor depended on is not called. A dependency cycle is a build error.
- **Deduplication**: Batch methods receive deduplicated arrays of IDs.
- **IDs and existence**: An ID returned by a Query or Relation means the model exists. `@ResolveMultiField` cannot return `null` for an ID; when no data exists for an ID, throw. Only the Query or Relation that selects IDs decides `null`, through its own return type.
- **Map Integrity**: Return `ReadonlyMap` must include every input ID as a key. Each value must follow the declared result type. Return an empty array when a non-null list relation has no targets.
- **Cache Scope**: Hydrated model data is **scoped strictly to a single GraphQL operation**.
- **Error Handling**: Failures propagate as GraphQL errors according to schema nullability.

---

## Schema-First {#schema-first}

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

Mount `schema` in `graphql()`:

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
import { args, Query, ResolveField, Resolver } from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });

@Resolver()
export class UserResolver {
  // 1. Query returns only the target ID
  @Query()
  user(input = args(GetUserInput)): Pick<User, 'id'> {
    return { id: input.id };
  }

  // 2. Receives parent ID and resolves the field value individually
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
import { args, Query, ResolveField, Resolver } from '@zeltjs/graphql';
import * as v from 'valibot';
import type { User } from './models';

export const GetUserInput = v.object({ id: v.string() });

@Resolver()
export class UserResolver {
  // 1. Query returns only the target ID
  @Query()
  user(input = args(GetUserInput)): Pick<User, 'id'> {
    return { id: input.id };
  }

  // 2. Receives parent ID and resolves the field value individually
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

## Queries without model resolution

`@QueryData()` publishes the returned value directly. No `id` or model definition is required.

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

The return type determines the output type, including supported nested objects, arrays, nullable values, and Promises. Use `args(schema)` for arguments and `@QueryData('fieldName')` for an explicit field name. An `id` property remains ordinary data. Direct data and model queries can share a resolver class.

## Output Type Names {#output-type-names}

A GraphQL output type is named after the TypeScript type it comes from. This applies to every type reached from a return type that is not a model.

- **Declared types** (a type alias, interface, or class) keep their own name wherever they appear, so one TypeScript type is one GraphQL type. `Owner.user: User` is `User`.
- **Generic types** append the names of their type arguments in declared order. `Page<User>` is `PageUser`, and `Result<User, NotFound>` is `ResultUserNotFound`. An alias of an instantiation is a declared type of its own: `type UserPage = Page<User>` is `UserPage`.
- **Inline object types** and **string literal unions** (enums) are named by the path that reaches them. The property `shipping` of `Order` is `OrderShipping`, and an inline root return type is `<Field>Payload`. A string literal union that a root field or a `@ResolveField()` returns under an alias is named after the alias as a declared type is, so `type Flag<T extends string> = T | 'none'` returned as `Flag<'on'>` is the enum `FlagOn`.

A type argument contributes its name as follows.

| Type argument | Name |
| --- | --- |
| Declared type | Its GraphQL name (`Page<User>` is `PageUser`) |
| `string`, `number`, `boolean` | `String`, `Float`, `Boolean` |
| String literal | Its letters and digits in PascalCase (`'low_stock'` is `LowStock`) |
| Non-negative integer literal | Its digits (`404` is `404`) |
| `true`, `false` | `True`, `False` |
| `T[]` | Name of `T` followed by `List` |
| `T \| null`, `T \| undefined` | Name of `T` followed by `OrNull` (`boolean \| null` is `BooleanOrNull`) |

Any other type argument is a build error: an inline object, a union without an alias (including the keys of `Record<'a' | 'b', T>`, `Pick<T, 'a' | 'b'>`, and `Omit<T, 'a' | 'b'>`), a negative or fractional number literal, a string literal with no letter or digit, or a type parameter of a generic resolver class or method. Declare a named type for the argument and pass that instead, or give the whole instantiation an alias: `type Contact = Pick<Account, 'email' | 'plan'>` is `Contact`.

Two different TypeScript types never share a GraphQL type. When two types would get the same name, for example two `User` types declared in different modules, the build fails and reports both declarations. Rename one of them. A type declared inside a generic function or class is a different type for every instantiation, so declare it at module level and pass the type as a type argument. GraphQL reserves the names `Query`, `Mutation` and `Subscription` for the root types, so a type of one of those names is a build error too: rename it, or declare `interface Plan extends Subscription {}` and return that. A plain alias (`type Plan = Subscription`) keeps the name `Subscription`.

A declared type is defined once and can refer to itself, directly or through other types: `type Category = { name: string; children: Category[] }` publishes `children: [Category!]!`. A generic type that passes a new type argument to itself at every level, such as `type Deep<T> = { next: Deep<T[]> }`, never ends and is a build error. So is a list of itself, such as `type Matrix = Matrix[]`. An object type without a name that holds itself, such as the `node` of `interface Holder { node: { children: Holder['node'][] } }`, has no name to refer back to and is a build error too: declare it as a type of its own.

A string literal union becomes an enum whose values are the literals in upper snake case. The values are listed in alphabetical order, whatever order the union is written in. The build fails when two literals of one enum become the same value (`'foo'` and `'Foo'` are both `FOO`), when one enum name stands for two different sets of literals, and when an enum sits in a list of lists.

The build validates the generated SDL as a GraphQL schema. A schema without a `Query` field and a property whose name starts with `__` are build errors.

### Unions

A union of two or more object types becomes a GraphQL union. Declare the union as a type alias, and declare every member as a named type. An inline `Cat | Dog` return type is a build error.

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

The name survives `Promise`, an alias of `Promise`, `| null`, arrays, optional properties, and inferred return types. An alias of an instantiation, such as `type UserLookup = Result<User, NotFound>`, names the union `UserLookup`. A nullable type takes the alias of its part without `null` and `undefined`, and only when that part is itself a union: `type MaybePet = Pet | null` is the union `Pet`, while an alias one level further out, `type OptionalPet = MaybePet | undefined`, is a union of its own named `OptionalPet`. An alias whose own members include `null`, such as `type NullablePet = Cat | Dog | null`, is the union `NullablePet`, also where `| undefined` or an optional property is added to it. Union members are listed by name in code-unit order, so uppercase letters sort before lowercase ones, and instantiations of one generic are listed by their type arguments.

At runtime the member is the one whose identifying fields are all own properties of the returned value, and the request fails unless exactly one member matches. The identifying fields of a member are its required properties that are not getters. The build fails when a value of one member can match another member as well: every identifying field of the other member is a property the first member declares, required or optional. `{ radius: number; side?: number } | { side: number }` is rejected because `{ radius: 1, side: 2 }` matches both. The build sees only the declared properties. TypeScript accepts a value with more properties than its type declares, such as an object first assigned to a variable or an instance of a subclass, and a value of one member that also carries every identifying field of another member matches both, so that request fails. Choosing a member by the value of a discriminant literal such as `kind: 'paid'` is not implemented, so members that differ only in such a literal are rejected.

A `@ResolveField()` parent that is not a model must be an object type that a query, mutation, or field returns, written as that field writes it. `Page<User>` and `type UserPage = Page<User>` are two GraphQL types, so a parent of `Page<User>` does not add a field to `UserPage`. A union cannot be a parent.

### Custom scalars

A custom scalar takes three steps: declare it, derive its type with `GqlOutput`, and register it on the endpoint.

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

There are two rules.

- **A field is published as the scalar wherever its TypeScript type is still `GqlOutput<typeof Scalar>`.** It does not matter how the type got there: a return annotation or an inferred return type, a property, an alias of an alias, `Money | null`, a type argument (`Page<Money>`, `Result<Money, NotFound>`), a mapped type, or an intersection. Where TypeScript itself yields the plain value type, such as `price as string`, a string concatenation, or a mapped type that replaces the property types, the field is published as the plain type.
- **Every scalar the types use is registered in `scalars`.** A scalar that is missing there is a build error that names the field and the scalar. The type says which scalar a value is, and the endpoint holds the codec that serializes it, the same way it holds the resolvers.

`GqlOutput` is the scalar's value type with an optional marker property that carries the scalar's name and value type. Editors show `Money` as `{ readonly cents: number; } & { __zeltGraphqlScalar?: GqlScalarMark<"Money", { readonly cents: number; }>; }`. The build reads the marker from the type TypeScript resolves. The marker property itself is never published.

- The marker is optional, so a plain value of the value type is assignable to `Money`. The values of two scalars of different names are not assignable to each other.
- A scalar is whatever `gqlScalar` returns. It can be made by a helper function, take its codec from a variable, stay unexported, or come from a package: import it and register it.
- `scalars` holds one scalar of a name, and registering two of one name is an error. A registered scalar that no type uses is not published and is not an error.
- A scalar is its name: the values of a name are serialized by the scalar registered under that name. Two names that become one GraphQL name, such as `product-id` and `ProductId`, are two scalars, and a value marked with one of them is a build error when the endpoint registers the other. The build does not compare the value type of the registered codec with the value type in the marker. The value type in the marker only tells whether two different scalars were given one name. When the value types that the published types mark with one name are not all assignable to one another in both directions, the build fails and lists them, because one codec cannot serve them all. Value types that are assignable to one another count as one. Only the types the schema publishes are compared.
- A scalar named like a built-in scalar, an object type, an enum or a union of the schema is a build error.
- A marked type is published as the scalar while it is still a value the scalar serializes: it is assignable to the scalar's value type, and its object members declare no property that the value type does not take. The value type takes the properties it declares, every property under a string index signature (`Record<string, string>` takes `id`), and a property with a numeric name under a number index signature. A part of a union value type is such a value, for example a JSON value narrowed with `typeof value === 'string'`, and so is `Readonly<Money>`.
- A type that adds a property to an object value, through an object spread, an intersection, or an interface, still carries the marker, but the scalar would drop the added property. It is a build error: declare a type that holds the scalar value in a property. A type that is no longer assignable to the value type, such as `Partial<Money>` or `Omit<Money, 'cents'>`, is a build error as well.
- A mapped type that is applied to nested properties, such as a deep-readonly utility, reaches the scalar value as well. An object value stays the scalar when the utility leaves functions as they are (`T extends (...args: never[]) => unknown ? T : ...`); a utility that maps functions too, or a deep `Partial`, rewrites the marker and is a build error. A primitive value, and `ID`, is a build error under a utility that tests `T extends object`, because TypeScript then maps over the marked primitive as an object: make the utility leave primitive values as they are, or keep the scalar value out of it.
- A primitive value keeps its brands, whatever the scalar's value type is: `Sku & { __brand: true }` is `Sku`, and a scalar whose value type is itself a branded string takes a further brand. A primitive holds no property at runtime, so a brand adds nothing the scalar could drop.
- A marker that cannot be read is a build error where the type is published, and the error names the field. A type that is only written in a place the schema does not publish, such as an unused parameter, has no effect: it raises no error for its marker, and its value type is not compared with the others of its name.
- One value has one scalar. `ID<Sku>`, and an intersection of the values of two scalars, are build errors.
- A union of two different scalars, or of a scalar and another type, is a build error. `Money | null` is a nullable `Money`. A scalar whose value type includes `null` is nullable as well.
- The value type must be a concrete type. `any` absorbs the marker, which is a build error, and the marked form of `unknown` accepts objects only. Declare the value type, for example a JSON value union.
- `ID` is read the same way. `ID` and `ID<UserId>` are published as `ID` in resolver return types as well as in models. `ID` is built in and is not registered.
- The build writes the names of the scalars the schema took from marked types into the manifest, as `scalarNames`. At startup the registered codecs are attached to exactly those scalars, and a listed scalar that is not registered fails the startup, whether `scalars` was passed or left out. A prebuilt entry is stale once the names of the registered scalars change.
- A schema-first endpoint does not support custom scalars: `zelt graphql codegen` rejects a schema whose fields use a custom scalar, and passing both `schema` and `scalars` to `graphql()` is an error. Its manifest lists no scalar, so startup checks none against a registration.
- The build functions of `@zeltjs/graphql/codegen` that take resolvers take the scalars in their options: `generateSdlForResolvers(resolvers, { scalars })`.

### Migrating names

Regenerate the prebuilt output and update client operations after upgrading.

- Nested declared types are no longer named by path. `OwnerUser` becomes `User`. This includes types nested in a generic (`PageItems` becomes `User`) and in an inline return type (`FPayloadUser` becomes `User`).
- Generic types gain their type arguments. `Page` becomes `PageUser`, `Partial<User>` becomes `PartialUser`, and a `Result` union becomes `ResultUserNotFound` with members `SuccessUser` and `FailureNotFound`.
- A declared return type always takes its own name. A method inherited from a base class returned `<Field>Payload` and now returns the declared name. An inferred inline object return was `Object` and is now `<Field>Payload` at a root and `<Parent><Field>` on a `@ResolveField()`.
- Enum values are now listed in alphabetical order. They used to follow the order in which the compiler met the literals, which could change between builds.
- Enum names change in three places. A TypeScript `enum` returned from a root field was named after its first member and now uses the enum's name. `State | null` at a root, written inline or as `type MaybeState = State | null`, is named `State`. An enum inside a generic follows the generic's new name (`PageItems` becomes `PageStateItems`).
- Union members are listed by name in code-unit order, and instantiations of one generic by their type arguments.
- Custom scalars are read from the type instead of from the annotation, and are registered on the endpoint. Declare the scalar as `gqlScalar('ProductId', { serialize: (value: string) => value })`: the name is inferred as a literal type, and the value type moves from the type argument to the codec's parameter. The previous `gqlScalar<string>('ProductId', ...)` no longer compiles. `GqlScalar` takes the name and the value type: `GqlScalar<'ProductId', string>`.
- Pass every scalar the types use to the endpoint: `graphql({ path, resolvers, scalars: [ProductIdScalar] })`. The build no longer looks for the module that declares a scalar, and a scalar that is not registered is a build error. `generateSdlForResolvers`, `generateGraphqlRuntimeForResolvers`, `createGraphqlExecutor` and `executeGraphqlRequest` take `scalars` in their options, and `computeGraphqlPrebuiltHash` takes them as its third argument. The executor requires every scalar the manifest lists in `scalarNames` to be among `scalars`, and leaving the option out registers none. A code-first manifest lists the custom scalars it publishes; a schema-first manifest lists none.
- `GqlOutput<typeof Scalar>` is now `string & { __zeltGraphqlScalar?: GqlScalarMark<"ProductId", string>; }`, which is what editors show. Plain values stay assignable; a value of one scalar is no longer assignable to a scalar of another name.
- A scalar whose value type is `any` is a build error, and one whose value type is `unknown` accepts objects only: declare the value type.
- The `scalarResolver` option of `graphqlPlugin()` and of the build functions is removed. The generated runtime module is plain data: it no longer imports application modules, and the manifest no longer has `scalarRefs` and `scalars`. It lists the names of the published custom scalars in `scalarNames` instead. Every prebuilt entry generated before this change is stale: run `zelt build` again.
- Fields that published the scalar's underlying type now publish the scalar: through a type argument (`ResultCentsValueNotFound` becomes `ResultCentsNotFound`), a generic alias, a mapped type that renames keys, an inferred return type, and every other place the type is kept. Fields that published the underlying object type (`PricedAmount`, `InvoiceLines`) publish the scalar as well.
- `id: ID` in a resolver return type was `String!` and is now `ID!`.
- A type that adds a property to the object value of a scalar, or that is no longer assignable to the scalar's value type, is a build error, and so are values of one scalar name whose value types are not assignable to one another.
- Recursive types, and types nested more than ten levels deep, were build errors and now build.
- A property typed `Pick<T, 'a' | 'b'>` or `Omit<T, 'a' | 'b'>` was named by its path and is now a build error, because the key union has no name. Give the type an alias. `Record<'a' | 'b', T>` behaves the same way.
- These are now build errors instead of merged or malformed output: a union without an alias, same-named types from different modules, two different inline object types that get the same path name, a union in which a value of one member can match another, a `@ResolveField()` whose parent is a union or a type that no field returns, a type argument that has no name, a type parameter of a resolver class or method, enum literals that become one value, an enum in a list of lists, and a schema without a `Query` field.
