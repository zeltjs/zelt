---
sidebar_label: GraphQL
---

# GraphQL

Zelt's `@zeltjs/graphql` is a GraphQL framework supporting both **Code-first** (generating schemas directly from TypeScript types) and **Schema-first** (generating type-safe helpers from GraphQL SDL).

The examples use a project with these packages installed:

```bash
pnpm add @zeltjs/core @zeltjs/graphql @zeltjs/adapter-node @zeltjs/validator-valibot graphql valibot
pnpm add -D @zeltjs/cli typescript tsdown @rollup/plugin-swc @swc/core
```

## Mounting Endpoints {#entry-points}

Declare an endpoint using `graphql()`:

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

## Code-first Base Layer {#code-first}

Code-first `@Query()`, `@Mutation()`, and `@ResolveField()` convert TypeScript return types directly from `ts.Type` into `.zelt/graphql/<key>.runtime.graphql` SDL and a prebuilt runtime manifest.

Plain objects, arrays, nullable values, Promises, enums, custom `gqlScalar` codecs, discriminated and structural unions, `@praha/byethrow` `Result` / `ResultAsync`, generic wrappers, recursive types, and `Pick` / `Omit` projections all convert directly — no separate decorator or schema boilerplate is needed.

The generated `.zelt/graphql/<key>.runtime.graphql` file feeds directly into client tools such as `gql.tada` and `graphql-codegen`.

### Returning `Result` unions, generics, recursive types, and projections {#result-and-unions}

Resolvers can return `Result.Result<T, E>` and `Result.ResultAsync<T, E>` from `@praha/byethrow`. The example projects the internal `AccountRecord` into a public `Account` so the SDL excludes `passwordHash`.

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

The resolver generates the following unions and enums.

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

Because single string literals (`'Success'`, `'Failure'`, `'NOT_FOUND'`, `'FORBIDDEN'`) become 1-value GraphQL enums, client type generators such as `gql.tada` and `graphql-codegen` reading `.zelt/graphql/<key>.runtime.graphql` preserve narrow discriminated union types end to end.

### Custom scalars (`gqlScalar`, `GqlOutput`, and `scalars`) {#custom-scalars}

Define a scalar with `gqlScalar('Name', { serialize })`. Use `GqlOutput<typeof Scalar>` for output values and add the scalar to the endpoint's `scalars` array.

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
  // Direct @Query returning a custom scalar
  @Query()
  shippingFee(): Money {
    return { cents: 500 };
  }

  // Custom scalar inside @praha/byethrow Result -> ResultMoneyNotFound / SuccessMoney
  @Query()
  quotePrice(): Result.Result<Money, NotFound> {
    return Result.succeed({ cents: 1299 });
  }

  // Model reference whose supplied and computed fields use custom scalars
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

`GqlOutput<typeof MoneyScalar>` accepts a plain `MoneyValue` and preserves the scalar name in aliases, inferred return types, and generics. The example uses the marker in a query result, a `Result` union, and supplied and computed Model fields. Two scalars can serialize the same TypeScript value type under different GraphQL names.

Choose a name with at least one ASCII letter. Names starting with `__` are reserved. `gqlScalar` also reserves `String`, `Int`, `Float`, `Boolean`, `ID`, `Query`, `Mutation`, and `Subscription`. The checks apply after normalization, so `float` and `I-D` are reserved too.

Use the same `gqlScalar` definition in `GqlOutput` and in the endpoint's `scalars` array. Registration matches definitions by name.

If a marked type uses an unregistered scalar, code-first SDL generation fails. At startup, every custom scalar declared in SDL needs a registered codec, including in schema-first endpoints. Each scalar name in the generated runtime manifest must also be declared as a custom scalar in SDL. The generated `.zelt/graphql/<key>.runtime.ts` stores the names as data. Pass the codecs through `graphql({ scalars: [...] })`.

### Output type conversion policy {#output-type-policy}

Code-first SDL generation requires TypeScript with `strictNullChecks: true`.

#### 1. Error when unrepresentable in GraphQL SDL

Types that have no valid GraphQL output representation fail at build time instead of silently degrading:

- `void` (including `Result.Success<void>` where `value: void` has no GraphQL field type), empty objects `{}` (0 GraphQL fields), and bare `null` or `undefined`.
- `any`, `unknown`, `never`, `bigint`, `symbol`, and unresolved generic type parameters.
- Functions, methods, and non-public (`private` / `protected` / `#private`) properties on objects (such as class instances with methods, `Date` or `Map` without a custom `gqlScalar`, and nested `Promise` properties).
- Index-signature dictionaries (`Record<string, T>`), empty or heterogeneous tuples (`[]`, `[string, number]`), mixed unions (`string | number`, `Account | string`), runtime-indistinguishable object unions, and name collisions between distinct TypeScript declarations (`GraphQL type name conflict`).

Give object union members a required property with disjoint literal values, including `null`, or exclude another member's required property with `?: never`. The generator rejects `{ a: string } | { b: string }` because TypeScript accepts values with both keys.

#### 2. Build warnings when client types widen

Types that can be represented in GraphQL SDL only by widening their TypeScript type succeed while emitting a build warning (via `ctx.warn` during `zelt build` / `zelt dev`, or `onWarning` in codegen APIs):

- Single boolean literals (`true`, `false`) widen to `Boolean` (union discriminants such as `ok: true | false` still resolve accurately at runtime via `unionLiterals`).
- Numeric literals, numeric literal unions, and numeric enums (`200`, `200 | 404`) widen to `Float`.
- Homogeneous tuples (`readonly [string, string]`) widen to GraphQL lists (`[String!]!`).
- String subtypes such as template literals (`` `user_${string}` ``) or string literals that cannot form distinct GraphQL enum identifiers (`""`, `'a-b' | 'a_b'`) widen to `String`.

Branded primitive intersections such as `string & { readonly __brand: 'UserId' }` and `number & { readonly __brand: 'Score' }` map to `String` and `Float` without a warning.

#### 3. Exact types and stable names

SDL names never depend on line numbers or file paths — moving declarations across lines or files keeps the generated schema stable:

- **String literals & enums**: Single string literals with identifier characters (`'Success'`, `'true'`), multi-string literal unions (`'draft' | 'published'`), and TypeScript string `enum`s emit GraphQL `enum` types with alphabetically sorted values and automatic runtime mapping (including nested lists such as `[['draft']]` → `[['DRAFT']]`).
- **Named & generic types**: Declared types keep their declared name (`Account`). Generic instantiations append named type arguments (`Page<Account>` → `PageAccount`, `Result.Result<Account, NotFound>` → `ResultAccountNotFound`).
- **Inline & projected types**: Unnamed types (`Pick<Account, 'id' | 'email'>`, `Omit<AccountRecord, 'passwordHash'>`, inline objects, inline unions, or generic instantiations with an unnamed type argument like `Result.Result<Account, NotFound | Forbidden>`) are auto-named from their GraphQL schema path (`QueryAccountPreview`, `MutationUpdateAccount`, `MutationUpdateAccountFailure`, `MutationUpdateAccountFailureError`).

---

## Model Layer: On-Demand ID Resolution & Batching {#model-layer}

The Model layer resolves fields on demand and batches lookups with DataLoader.

Models are **not** a separate mode that locks down a resolver class. Whenever any `@Query()`, `@Mutation()`, or `@ResolveField()` return type contains a single-key **`Pick<Model, 'id'>`** — whether directly, inside a pagination wrapper (`{ items: readonly Pick<User, 'id'>[]; pageInfo }`), or inside `Result.Result<Pick<User, 'id'>, NotFound>` — Zelt resolves `Model` fields on demand using `@ResolveMultiField`, `@ResolveField`, and `@Relation`. Multi-key picks such as `Pick<Account, 'id' | 'email'>` remain ordinary value objects.

The model type declares public fields (supporting the full Code-first output type engine: scalars, enums, custom scalars, value objects, and unions/`Result`) and `$`-prefixed private properties used only during server-side resolution.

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

**`@ResolveMultiField`** hydrates model source data for batched IDs in a single operation.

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

### Composing Models with Pagination, `Result`, and `@Mutation` {#model-composition}

Because the Model layer sits directly on top of the Code-first output engine, `Pick<User, 'id'>` composes naturally inside pagination objects, `@praha/byethrow` `Result` unions, and `@Mutation()` methods in the **same** resolver class — and Model fields themselves can be enums, custom scalars, value objects, or `Result` unions:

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
  // Paginated query: items batch-hydrate through @ResolveMultiField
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

  // @Mutation in the same resolver class, returning a hydrated Model inside Result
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
- **ID Objects**: Single-key `Pick<Model, 'id'>` references (e.g. `{ id: input.id }`) hydrate on demand anywhere they appear in `@Query`, `@Mutation`, `@Relation`, or nested output objects/unions. Multi-key `Pick<Model, 'id' | 'name'>` remains an ordinary value object.
- **On-demand execution**: Zelt calls only the resolvers of the fields a client requests. The properties a resolver declares with `Pick<Model, ...>` are resolved first by the `@ResolveMultiField` or `@ResolveField` that resolves them. A resolver that is neither requested nor depended on is not called. A dependency cycle is a build error.
- **Deduplication**: Batch methods receive deduplicated arrays of IDs.
- **IDs and existence**: An ID returned by a Query, Mutation, or Relation means the model exists. `@ResolveMultiField` cannot return `null` for an ID; when no data exists for an ID, throw. Only the operation selecting IDs decides `null` or a `Result` failure, through its own return type.
- **Map Integrity**: Return `ReadonlyMap` must include every input ID as a key. Each value must follow the declared result type. Return an empty array when a non-null list relation has no targets.
- **Cache scope.** Query fields share one Model cache per operation. Each top-level Mutation field starts with a fresh cache and shares it with its nested selections.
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

Running `zelt build` or `zelt dev` automatically analyzes schemas and emits precompiled artifacts to `.zelt/prebuilt.ts` alongside `.zelt/graphql/<key>.runtime.graphql`.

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

- **Build Time (`zelt build` / `zelt dev`)**: TypeScript analysis engine inspects output types, model declarations, providers, field dependencies, and relations to generate the manifest and SDL.
- **Runtime Startup**: Validates prebuilt entries, endpoint paths, resolver names, decorator types, and exposed field names. Type and relation nullability/list checks compare the prebuilt manifest with the SDL; startup does not re-analyze the resolver TypeScript types. Regenerate prebuilt output after type changes and deploy it with the application.

---

## HTTP Protocol Details {#http}

HTTP transport conforms to `graphql-http` and execution is powered by `graphql-js`:

- **Methods**: `GET` accepts queries; `POST` accepts queries and mutations.
- **Headers**: Supports `Content-Type: application/json` and `Accept: application/graphql-response+json`.
- **Status Codes**: When using `application/graphql-response+json`, syntax errors, validation errors, and variable errors return HTTP 400; execution results return HTTP 200.
