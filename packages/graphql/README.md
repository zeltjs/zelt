# @zeltjs/graphql

`@zeltjs/graphql` is experimental.

The runtime manifest shape and generated helper APIs may change before stable
release. This package is safe to try in Zelt applications, but app code should
stay on the app-authoring APIs listed below.

## Requirements and GraphQL 17 migration

Install GraphQL 17 alongside this package:

```sh
pnpm add @zeltjs/graphql graphql@^17.1.0
```

`graphql` is a peer dependency so the application and executor share the same
GraphQL instance. When migrating from GraphQL 16, upgrade the application's
`graphql` dependency to 17 as well. Import custom validation rules and GraphQL
types from that shared package; do not pass rules from a separate GraphQL 16
installation. Mixed instances can break type recognition and validation,
including introspection restrictions.

## Runtime model

GraphQL support is built around a shared runtime manifest:

- `schemaSdl`
- resolver bindings
- runtime metadata such as enum, scalar, and union mappings

The executor consumes the runtime manifest. Code-first and schema-first are
frontends that produce the same manifest, which is delivered to the running
app as a prebuilt module rather than loaded by the app itself.

```text
Code-first:
  Resolver code + args(schema)
    -> zelt build / zelt dev
    -> .zelt/graphql/<key>.runtime.ts (graphqlPrebuilt) + sibling .graphql
    -> .zelt/prebuilt.ts (zeltPrebuilt)
    -> entry imports zeltPrebuilt -> adapter(app, { prebuilt })
    -> /graphql runtime

Schema-first:
  schema.graphql
    -> zelt graphql codegen
    -> generated typed helpers
    -> resolver code
    -> zelt build / zelt dev
    -> .zelt/graphql/<key>.runtime.ts (graphqlPrebuilt) + sibling .graphql
    -> .zelt/prebuilt.ts (zeltPrebuilt)
    -> entry imports zeltPrebuilt -> adapter(app, { prebuilt })
    -> /graphql runtime
```

## API boundary

### Supported experimental app-authoring APIs

Application code may use these APIs directly:

- `graphql()`
- `Resolver`
- `Query`
- `Mutation`
- `ResolveField`
- `ResolveMultiField`
- `Relation`
- `args()`
- `gqlScalar()`
- `GqlOutput`

`graphql({ path, resolvers, scalars?, schema? })` declares the endpoint. Whether the
endpoint is code-first or schema-first is decided per endpoint, by whether
`schema` is passed: omit it for code-first, or pass the `schema` export from
a `zelt graphql codegen`-generated helper for schema-first. Pass custom
`gqlScalar()` codecs in `scalars` for any `GqlOutput<typeof Scalar>` types used
by the endpoint's resolvers. Either way,
`graphql()` never references the generated runtime directly — that is
supplied separately, through the adapter's `prebuilt` option (see Build flow
below).

Each endpoint has an identity key: `graphql({ path, resolvers, name })` — an
optional `name`, defaulting to `'graphql'` when omitted, same convention as
`http()`'s `name` option. The key namespaces the endpoint's prebuilt entry and
generated filename. Mounting more than one `graphql()` requires a distinct
`name` per endpoint; two endpoints sharing a key is a build-time error. `name`
must match `/^[A-Za-z0-9_-]+$/` and cannot be a reserved Windows device name
(`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`9`, `LPT1`-`9`); `graphql()` throws
immediately for an invalid `name`. Any mix of endpoints — multiple
schema-first lines, multiple code-first lines, or both together — can coexist
in the same app; each line binds only its own schema (or resolver-derived
SDL) and resolvers.

Build-time APIs such as `graphqlPlugin()`, `generateGraphqlSdl()`, and
`generateSdlForResolvers()` are exported only from `@zeltjs/graphql/codegen`.

### Generated-code API

These exports are required for schema-first generated helpers. Application code
should not call them directly:

- `readGraphqlArgs()`
- `validateGraphqlArgs()`

Use `args(schema)` in code-first mode. Use generated helpers such as
`Gql.Query.product.args()` in schema-first mode.

### Advanced and internal-ish API

Runtime integration APIs used by adapters and framework internals remain on
`@zeltjs/graphql`:

- `createGraphqlExecutor()`
- `executeGraphqlRequest()`
- `GraphqlRuntimeManifest`
- `GeneratedGraphqlRuntime`
- `GraphqlPrebuiltEntry`
- `computeGraphqlPrebuiltHash()`

Generation, TypeScript inspection, GraphQL metadata getters, and type
conversion helpers are available from `@zeltjs/graphql/codegen`.

## Code-first output type conversion

Code-first `@Query()`, `@Mutation()`, and `@ResolveField()` convert TypeScript
return types directly from `ts.Type` to `.zelt/graphql/<key>.runtime.graphql` SDL:

```ts
import { Query, Resolver } from '@zeltjs/graphql';

@Resolver()
class StatusResolver {
  @Query()
  health() {
    return { status: true };
  }
}
```

`args(schema)` and explicit field names (`@Query('health')`) work uniformly on
every query and mutation. Plain objects, `Pick<T, 'id' | 'email'>` (multi-key
picks), `@praha/byethrow` `Result`, unions, generics, recursion, and Model
references (`Pick<Model, 'id'>`) all compose freely in the same resolver class.

### Output type conversion policy

Code-first SDL generation requires TypeScript with `strictNullChecks: true`. The generator applies three rules.

1. **Types without an SDL representation fail at build time.**
   - `void` (including `Result.Success<void>` where `value: void` has no GraphQL field type),
     empty objects `{}` (0 GraphQL fields), bare `null` or `undefined`,
     `any`, `unknown`, `never`, `bigint`, `symbol`, and unresolved generic type parameters.
   - Functions or methods on object types (including class instances with methods,
     `Date`/`Map` without a custom `gqlScalar`, and nested `Promise` fields).
   - Index-signature dictionaries (`Record<string, T>`), empty or heterogeneous tuples
     (`[]`, `[string, number]`), mixed primitive/object unions (`string | number`, `Account | string`),
     runtime-indistinguishable object unions, and name collisions between distinct
     TypeScript declarations (`GraphQL type name conflict`).
   - Object union members need runtime-exclusive discriminants. Use required properties with
     disjoint sets of literal values, including `null`, or exclude the other member's required
     property with `?: never`. TypeScript allows values with both keys in
     `{ a: string } | { b: string }`, so the generator rejects that union.
   - Non-public class properties and non-finite numeric literals such as `1e999`.
2. **Types that widen in SDL generate a build warning.**
   - Single boolean literals (`true` / `false`) widen to `Boolean` with a build warning
     (runtime union discriminants such as `ok: true | false` still resolve accurately via `unionLiterals`).
   - Numeric literals, numeric literal unions, and numeric enums (`200`, `200 | 404`) widen to `Float` with a warning.
   - Homogeneous tuples (`readonly [string, string]`) widen to `[String!]!` with a warning.
   - String subtypes such as template literals (`` `user_${string}` ``) or string literals that
     cannot form distinct GraphQL enum identifiers (`""`, `'a-b' | 'a_b'`) widen to `String` with a warning.
   - Primitive intersection brands such as `string & { readonly __brand: 'UserId' }` and
     `number & { readonly __brand: 'Score' }` map to `String` and `Float` without a widening warning.
   - The generator reports warnings through `ctx.warn` during `zelt build` and `zelt dev`.
     The codegen APIs report warnings through `onWarning`.
3. **Exact mappings retain declared names or use names derived from the GraphQL path.**
   - Single string literals with identifier characters (`'Success'`, `'true'`), multi-string
     literal unions (`'draft' | 'published'`), and TypeScript string `enum`s emit GraphQL `enum`
     types with alphabetically sorted values and automatic runtime mapping (including nested lists
     such as `[['draft']]` -> `[['DRAFT']]`).
   - Declared named types keep their declared name (`Account`). Generic instantiations append
     named type arguments (`Page<Account>` -> `PageAccount`,
     `Result.Result<Account, NotFound>` -> `ResultAccountNotFound` = `FailureNotFound | SuccessAccount`).
   - Unnamed/inline types (`Pick<Account, 'id' | 'email'>`, `Omit<AccountRecord, 'passwordHash'>`,
     inline objects, inline unions, or generic instantiations with an unnamed type argument such as
     `Result.Result<Account, NotFound | Forbidden>`) are auto-named deterministically from their
     GraphQL schema path (`QueryAccountPreview`, `MutationUpdateAccount`,
     `MutationUpdateAccountFailure`, `MutationUpdateAccountFailureError`). Moving declarations
     across lines or files never changes generated SDL names.

### Returning `@praha/byethrow` `Result` and object unions

Resolvers can return `Result.Result<T, E>`, `Result.ResultAsync<T, E>`, and
`Result.ResultMaybeAsync<T, E>` from `@praha/byethrow`. They can also return distinguishable
object unions, generic types, recursive types, and projections made with `Pick` or `Omit`.
The following resolver projects the internal `AccountRecord` into a public `Account` so the SDL
excludes `passwordHash`.

```ts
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

type NotFound = { readonly kind: 'NOT_FOUND'; readonly accountId: string };
type Forbidden = { readonly kind: 'FORBIDDEN'; readonly reason: string };
type Page<T> = { readonly items: readonly T[]; readonly nextCursor: string | null };

@Resolver()
class AccountResolver {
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

  @Mutation()
  updateAccount(): Result.Result<Account, NotFound | Forbidden> {
    return Result.fail({ kind: 'FORBIDDEN', reason: 'insufficient_role' });
  }
}
```

Single string literal discriminants such as `Result`'s `type: 'Success' | 'Failure'` and
`kind: 'NOT_FOUND'` are emitted as 1-value GraphQL enums (`enum SuccessAccountType { SUCCESS }`,
`enum FailureNotFoundType { FAILURE }`), so GraphQL clients using `gql.tada` or `graphql-codegen`
against the generated `.zelt/graphql/<key>.runtime.graphql` schema keep narrow discriminated
union types instead of widening to `string`.

### Custom scalars (`gqlScalar`, `GqlOutput`, and `scalars`)

Define a custom scalar with `gqlScalar('Name', { serialize })` and mark output
types with `GqlOutput<typeof Scalar>`:

```ts
import { createApp, http } from '@zeltjs/core';
import type { GqlOutput } from '@zeltjs/graphql';
import { gqlScalar, graphql, Query, Resolver } from '@zeltjs/graphql';

export const MoneyScalar = gqlScalar('Money', {
  serialize: (value: { readonly cents: number }) => value.cents,
});

export type Money = GqlOutput<typeof MoneyScalar>;

@Resolver()
class BillingResolver {
  @Query()
  total(): Money {
    return { cents: 1299 };
  }
}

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

`GqlOutput<typeof MoneyScalar>` accepts plain values of the type that `serialize`
takes. The marker preserves the scalar name in aliases, inferred return types,
generics, `Result` unions, and Model fields. Two codecs can use the same TypeScript
value type with different GraphQL names.

Choose a name with at least one ASCII letter. Names starting with `__` are reserved.
`gqlScalar` also reserves the built-in scalar names `String`, `Int`, `Float`,
`Boolean`, and `ID`, and the root names `Query`, `Mutation`, and `Subscription`.
These restrictions apply after normalization, so `float` and `I-D` are reserved too.

Use the same `gqlScalar` definition in `GqlOutput` and in the endpoint's
`scalars` array. Registration matches definitions by name. Code-first SDL
generation fails if a marked output uses an unregistered scalar. At startup,
every custom scalar declared in SDL needs a registered codec, including in
schema-first endpoints. Each name listed in the generated runtime manifest must
also be declared as a custom scalar in SDL. The generated
`.zelt/graphql/<key>.runtime.ts` stores the scalar names as data. The endpoint
supplies the codecs.

## Model layer (on-demand ID resolution and batching)

Model resolution builds on top of the code-first output engine rather than
locking a resolver class into a separate mode.

GraphQL scalar names follow the declared TypeScript type. `id: string` generates
`String!`; to emit `ID!`, import `ID` from `@zeltjs/graphql` and declare `id: ID`.
`ID<T extends string = string>` keeps the brand of a branded string (for example
`id: ID<UserId>`). Other branded strings and numbers map to `String` and `Float`.

Declare public fields and `$`-prefixed private resolution properties in a named
model type. Model public fields support the full code-first output type engine
(scalars, enums, custom `gqlScalar` types, value objects, and unions / `Result`).
`@ResolveField()` and `@Relation()` resolve declared fields; `@ResolveMultiField()`
may supply several properties together and is optional when fields need only the ID.

Any single-key `Pick<Model, 'id'>` anywhere in a `@Query()`, `@Mutation()`, or
direct `@ResolveField()` return type triggers ID hydration and DataLoader batching.
Model references can appear in a pagination wrapper, a `Result` value, or another
output object.
Multi-key picks such as `Pick<Account, 'id' | 'email'>` remain ordinary value
objects. All three model method kinds (`@ResolveMultiField`, `@ResolveField`,
`@Relation`) share the same contract: a single parent returns its result, and an
array of parents returns a `ReadonlyMap` keyed by parent ID. Both forms may return
a value or a `Promise` for the whole result. Batch parent Picks must include `id`.
A missing nullable Query or Mutation result can be `null` or `undefined`.
A missing nullable `@Relation()` target uses `null`.
`@ResolveField()` may be async and perform I/O; single-parent I/O is permitted
without a build warning.

Properties beginning with `$` remain available to providers and dependent
methods but are excluded from the GraphQL schema. A provider returns the
model or a `Pick<Model, keys>` of its supplied properties (including `id`), directly for one ID
or in a Map keyed by the requested IDs for a batch. Missing targets are
explicit null values; malformed Maps are errors. Map values are results,
not individual Promises. The provider return type assigns its public fields to
that provider: returning `Model` assigns all public fields, while returning
`Pick<Model, keys>` assigns only those keys. A field must have exactly one
supplier, so exclude fields resolved by `@ResolveField()` or `@Relation()` from
the provider Pick; supplying the same field twice is a build error.
Single providers cache by model and ID within the same query or top-level mutation field. Distinct
IDs invoke them individually.

The [GraphQL guide](https://zeltjs.com/docs/graphql) covers the code-first base
layer, output conversion policy, model layer (Levels 1–3), pagination and
`Result` composition, and runtime contracts.

## HTTP transport and dependencies

GET executes queries; POST executes queries and mutations. `graphql-http`
handles request parsing, media-type negotiation, and protocol responses.
Clients should send `Content-Type: application/json` for POST and use
`Accept: application/graphql-response+json` to distinguish GraphQL request
errors from execution results by HTTP status. Model batching is internal
and does not enable arrays of GraphQL HTTP requests.

The implementation uses maintained, MIT-licensed libraries rather than
reimplementing their responsibilities:

- `graphql` 17.1.0: schema validation and GraphQL execution, including
  fragments, directives, and null propagation. See the
  [17.1.0 release](https://github.com/graphql/graphql-js/releases/tag/v17.1.0).
- `graphql-http` 1.23.1: GraphQL-over-HTTP processing. See its
  [releases](https://github.com/graphql/graphql-http/releases).
- `dataloader` 2.2.3 provides batching and caching for a query or a top-level mutation field. The release is
  older, but maintenance continued in
  [September 2026](https://github.com/graphql/dataloader/commit/65be452f5ffad3eede2d862dc26c96003fa87ef3).

These maintenance checks were performed on 2026-11-06. The runtime does not
require AsyncLocalStorage for batching: it captures Zelt's context and uses
an explicit portable scheduler. HTTP authentication, rate limits, and
application-specific resource limits remain application responsibilities.
Resolver error messages are returned by GraphQL; avoid including private
backend details in errors exposed by application resolvers.

## Code-first

Code-first resolvers use classes, decorators, and Standard Schema argument
definitions. The build step generates SDL and a runtime manifest.

```ts
import { createApp, http } from '@zeltjs/core';
import { args, graphql, Query, Resolver } from '@zeltjs/graphql';
import * as v from 'valibot';

const GetProductInput = v.object({
  id: v.string(),
});

type Product = {
  readonly id: string;
  readonly name: string;
};

@Resolver()
class ProductResolver {
  @Query()
  product(input = args(GetProductInput)): Product {
    return { id: input.id, name: 'Keyboard' };
  }
}

export const app = createApp([
  http({
    children: [
      graphql({
        path: '/graphql',
        resolvers: [ProductResolver],
      }),
    ],
  }),
]);
```

`args(schema)` defines GraphQL field arguments from a Standard Schema and
validates them at runtime. SDL generation requires a schema adapter for the
Standard Schema implementation.

## Schema-first

Schema-first starts from SDL and generates typed helpers.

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

This writes `src/generated/graphql.ts` with a `Gql` namespace of typed helpers
and a `schema` export (`{ sdl }`) that identifies this schema. It also upserts
an entry into `<cwd>/.zelt/graphql-codegen.json`, pairing the schema's content
hash with this helper's path — `graphqlPlugin()` uses that pairing later to
find where to write resolverChecks for an endpoint (see Build flow below).

Resolvers use generated `Gql` helpers:

```ts
import { Query, Resolver } from '@zeltjs/graphql';
import { Gql } from '../../generated/graphql';

@Resolver()
class ProductResolver {
  @Query()
  product(input = Gql.Query.product.args()): Gql.Query.product.Result {
    return { id: input.id, name: 'Keyboard' };
  }
}
```

Pass the helper's `schema` export to `graphql()` to bind this endpoint to it:

```ts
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

Each schema-first `graphql()` endpoint is paired with its schema this way —
in application code, not through plugin configuration. Because the pairing
lives at the `graphql()` call site, an app can mount several schema-first
lines (or mix schema-first and code-first lines) side by side, each with its
own `name`:

```ts
graphql({ name: 'storefront', path: '/graphql', resolvers: [...], schema: storefrontSchema }),
graphql({ name: 'admin', path: '/admin/graphql', resolvers: [...], schema: adminSchema }),
```

`storefrontSchema` and `adminSchema` come from two separate `zelt graphql
codegen` runs, each with its own `--out`. The two lines never share resolvers
or schema — a query sent to `/graphql` only sees the storefront schema's
fields, and a query sent to `/admin/graphql` only sees the admin schema's.

Additional runtime validation can be layered onto generated helpers:

```ts
@Query()
product(input = Gql.Query.product.args(GetProductInput)): Gql.Query.product.Result {
  return { id: input.id, name: 'Keyboard' };
}
```

In schema-first mode, SDL remains the source of truth. A Standard Schema passed
to generated args helpers is treated as additional validation.

`args<T>()` is intentionally not part of the user-facing API. Schema-first types
should come from generated helpers, not handwritten generic arguments.

## Build flow

Only the platform entry file imports build-generated runtime output —
everything under `.zelt/`. The app definition never imports it, so building
an app for the first time never hits a chicken-and-egg problem there.
Schema-first apps do import generated code (the typed helpers `zelt graphql
codegen` writes to `src/generated/graphql.ts`), but codegen runs directly
from `schema.graphql` and doesn't require evaluating the app, so no
chicken-and-egg problem arises there either.

```ts
import { graphqlPlugin } from '@zeltjs/graphql/codegen';
```

Register the plugin in `zelt.config.ts`:

```ts
import { defineConfig } from '@zeltjs/cli';
import { graphqlPlugin } from '@zeltjs/graphql/codegen';

export default defineConfig({
  app: () => import('./src/app').then((m) => m.app),
  plugins: [graphqlPlugin()],
  build: { entry: './src/node.ts' },
  dev: { entry: './src/node.ts' },
});
```

`zelt build` and `zelt dev` then run two generation steps automatically:

1. Each registered `graphqlPlugin()` writes `.zelt/graphql/<key>.runtime.ts`
   (`export const graphqlPrebuilt = { runtime, resolversHash }`) and a sibling
   `.graphql` SDL file, one pair per `graphql({ path, resolvers })` endpoint.
   `<key>` is the endpoint's validated key (its `name`, or `graphql` when
   omitted; see above), so two `graphql()` endpoints only collide if they
   share a key — pass a distinct `name` to each to disambiguate.
2. The CLI collects every plugin's contributions and writes `.zelt/prebuilt.ts`
   (`export const zeltPrebuilt = {...} satisfies ZeltPrebuilt`), which re-exports each generated
   module under its key, namespaced under the `graphql` feature. This file is
   always generated, even when no plugin contributes anything.

The platform entry file statically imports `zeltPrebuilt` and passes it to the
adapter:

```ts
import { onNode } from '@zeltjs/adapter-node';
import { app } from './app';
import { zeltPrebuilt } from '../.zelt/prebuilt';

const nodeApp = await onNode(app, { prebuilt: zeltPrebuilt });
```

Every adapter (`onNode`, `onBun`, `onCloudflareWorkers`, `onElectron`,
`onLambda`) accepts the same `prebuilt` option. Because the entry file uses
only a static `import`, this works unmodified under bundlers that require
static imports, such as the Cloudflare Workers `wrangler` bundle — there is no
filesystem fallback on any platform.

A single `graphqlPlugin()` handles every endpoint in the app — code-first,
schema-first, or a mix — because each endpoint carries its own line (see
API boundary above). There is no `mode` option to choose between them.

### Code-first

1. Write resolvers.
2. Configure `graphql({ path, resolvers })`.
3. Add `graphqlPlugin()` to `plugins` in `zelt.config.ts`.
4. Run `zelt build` or `zelt dev`.
5. The platform entry file imports `zeltPrebuilt` from `../.zelt/prebuilt` and
   passes it to the adapter.

### Schema-first

1. Write `schema.graphql`.
2. Run `zelt graphql codegen --schema ... --out ...`.
3. Write resolvers using generated `Gql` helpers.
4. Configure `graphql({ path, resolvers, schema })`, passing the helper's
   `schema` export.
5. Add `graphqlPlugin()` to `plugins` in `zelt.config.ts` (same as code-first
   — no schema-first-specific options).
6. Run `zelt build` or `zelt dev`.
7. The platform entry file imports `zeltPrebuilt` from `../.zelt/prebuilt` and
   passes it to the adapter.

Repeat steps 1-4 with a different `--out` and a distinct `name` per endpoint
to add another schema-first line.

Automatic schema-first codegen during `zelt dev` is not part of this release
boundary. Run `zelt graphql codegen` explicitly whenever `schema.graphql`
changes, before `zelt build`/`zelt dev` — a missing or stale codegen manifest
entry (`<cwd>/.zelt/graphql-codegen.json`) fails the build with an error
telling you to rerun it.

Every schema-first endpoint automatically gets a type-check file asserting
each resolver method's return type is assignable to the corresponding
generated `Gql.Query`/`Gql.Mutation` result type. It is written next to the
codegen helper the endpoint's schema hashes to (`<helper>.resolver-checks.ts`,
or `<helper>.<name>.resolver-checks.ts` when two endpoints share a helper) —
there is no configuration for this; `graphqlPlugin()` discovers the pairing
through the codegen manifest.

## Current limitations

GraphQL requires the prebuilt module. If it is missing, if the endpoint's
prebuilt entry is missing, or if the entry file does not import `zeltPrebuilt`,
the endpoint throws at startup — there is no silent fallback on any platform.

Each endpoint is looked up in the prebuilt module by its key (the endpoint's
`name`, or `graphql` when omitted). If no entry exists under that key —
because the prebuilt is missing the endpoint, or it hasn't been built yet —
startup throws and tells you to rerun `zelt build`. Once an entry is found,
its embedded `resolversHash` — a SHA-256 fingerprint over the endpoint path,
resolver class names, and GraphQL method declarations — is checked against the value recomputed
from the running `graphql({ path, resolvers })` declaration. A mismatch means
the prebuilt entry is stale relative to the current resolvers, and startup
throws telling you to rerun `zelt build`. The fingerprint covers runtime decorator kinds, method names, and exposed
field names. Startup also checks the generated model metadata against the SDL.

GraphQL generation refreshes its TypeScript inspection cache at each build,
then reanalyzes types and dependencies. TypeScript-only argument, model, and
return-type changes are erased from JavaScript and cannot be detected at
startup if the old manifest and SDL remain mutually consistent. Regenerate
and rebuild after those changes, then deploy the matching app and prebuilt
together. This contract does not require an additional code transformation
to embed type fingerprints.

### Code-first

- Output types are converted directly from TypeScript `ts.Type` under the 3-principle
  conversion policy above (unrepresentable types error, widening types warn, and
  unnamed types auto-name from the GraphQL schema path).
- Complex GraphQL interfaces are limited.
- Code-first supports custom scalar codecs and object unions with runtime-exclusive discriminants
  (including `@praha/byethrow` `Result`).
- Field names default to method names. Explicit names are supported through
  decorators where available.
- Field args use Standard Schema runtime validation and require a schema adapter
  for SDL generation.

### Schema-first

- Schema-first codegen currently supports built-in scalars, object types,
  `Query`, and `Mutation`.
- Custom scalars, enums, unions, interfaces, and input objects are intentionally
  limited or deferred.
- Schema-first support for custom scalar codecs and named unions is still
  limited and will be expanded separately.
- Root `Query` and `Mutation` fields must have resolver bindings.
- Object fields may rely on GraphQL default field resolution.
- Generated `Gql.Query.<field>.args()` helpers are the main schema-first args
  API.
- User-facing `args<T>()` is intentionally not supported.

## Non-goals for this boundary

- New GraphQL feature support.
- Schema-first custom scalar, union, interface, enum, or input object support.
- Dev/watch codegen automation.
- Standard JSON Schema or vendor adapter registry.
- Zod adapter.
