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
- `ModelRef`
- `ResolveMultiField`
- `Relation`
- `IsTypeOf`
- `args()`
- `gqlScalar()`
- `GqlOutput`

`graphql({ path, resolvers, schema? })` declares the endpoint. Whether the
endpoint is code-first or schema-first is decided per endpoint, by whether
`schema` is passed: omit it for code-first, or pass the `schema` export from
a `zelt graphql codegen`-generated helper for schema-first. Either way,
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

## Query and mutation results

A query can return ordinary values without a model ID or a field provider.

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

Code-first reads the return type of each `@Query()` and `@Mutation()`.
Use `args(schema)` for arguments and `@Query('health')` to set a field name.
A `ModelRef<User>` starts field resolution wherever it appears in the output,
including inside objects, nullable fields and lists. For example, in
`{ user: ModelRef<User>; snapshot: { id: string } }`, only `user` uses
the providers for `User`. Both properties may contain the same `{ id }` value.

Dependent providers receive the original property values. For example,
`ModelRef<User> & { code: string }` retains `code` for a provider that needs it.
When resolving output fields, Zelt reads the ID of each reference object once
per root field, including inside objects and lists. A failed ID lookup belongs
to that output position. Code that reads the original object's getters itself
still observes their ordinary JavaScript behavior.

In schema-first mode it binds a root Query field in the supplied SDL.

## Model IDs and field providers

GraphQL scalar names follow the declared TypeScript type. After upgrading,
`id: string` generates `String!` instead of the previously inferred `ID!`.
To keep `ID!`, import `ID` from `@zeltjs/graphql` and declare `id: ID`.
`ID<T extends string = string>` keeps the brand of a branded string (for example
`id: ID<UserId>`). Other branded strings and numbers map to `String` and `Float`.
Regenerate prebuilt output and check client operations and schema compatibility
when migrating an existing endpoint.

Declare public fields and private `$` properties on the model. Each property
other than `id` has exactly one supplier. Use `@ResolveMultiField()` for one or
more properties. The input Pick declares dependencies and the result Pick
declares outputs. Each provider must supply at least one property besides
`id`. A returned `id` must match the requested row. Methods can have any name
and may depend on other methods.

Write `Pick<Model, keys>` directly for provider inputs, provider results and
relation inputs. If an alias hides the target model from the TypeScript
checker, generation fails. An inherited property such as `id` can belong to
many models. A provider result is read only for the declared outputs and
the optional ID check. These rules do not affect direct query results.

Model fields and direct outputs use the same GraphQL type conversion. For
example, `type Status = 'active' | 'on_hold'` produces one `Status` enum with
`ACTIVE` and `ON_HOLD` values, including in nullable lists. A relation uses
a target ID reference to resolve the related model.

Nested string unions use the alias retained by TypeScript for the enum name. For example, `ProductPublic.status: ProductStatus` now exposes
`ProductStatus` where earlier schemas used `ProductPublicStatus`. Regenerate
client types and update operations that reference those enum names. Inline
unions still derive their names from the containing type and field.

```ts
const millis = gqlScalar('EpochMillis', { serialize: (value: number) => value });
type Slot = { id: ID; $date: Date; startAt: GqlOutput<typeof millis> };

@Resolver()
class Slots {
  @Query()
  slot(): ModelRef<Slot> { return { id: '1' }; }

  @ResolveMultiField()
  load(row: Pick<Slot, 'id'>): Pick<Slot, '$date'> {
    return { $date: new Date(Number(row.id)) };
  }

  @ResolveMultiField()
  time(row: Pick<Slot, '$date'>): Pick<Slot, 'startAt'> {
    return { startAt: row.$date.getTime() };
  }
}

graphql({ path: '/graphql', resolvers: [Slots], scalars: [millis] });
```

Batch methods receive an array of Picks including `id` and return a Map keyed
by parent ID. A provider returns a Pick for each parent. A relation returns
`ModelRef<T>` for one target or `readonly ModelRef<T>[]` for many. Nullable
relations can return `null`, and nullable elements can be `null` too.
Every requested key must be present. Both modes allow an async
method. Dependencies resolve on demand and results are shared per method and
ID under one root field. Query and mutation aliases have separate caches.
Selections merged under the same root response key share a cache. A later
mutation root therefore resolves the updated model even for the same ID.
Missing suppliers, duplicates and dependency cycles
fail generation.

For migration, change `@Query()` and `@Relation()` return types from
`Pick<User, 'id'>` to `ModelRef<User>` wherever the result should start model
resolution. Both carry `{ id }` at runtime. The resolved reference must retain a
required string ID assignable to the target model's ID. For example,
`Partial<ModelRef<User>>` allows a missing ID and fails generation. A query returning a plain Pick
now exposes exactly the selected properties. Keep Pick for provider inputs,
provider outputs and relation inputs. Regenerate Drizzle resolvers and prebuilt
files after upgrading. Each query or mutation field has one binding.
Prebuilt artifacts that store queries under `modelFields.Query` must be
regenerated. The new format records model reference types at their output
fields, including fields nested inside other objects.

Regenerate prebuilt files for enums and object unions. Each enum stores its
original TypeScript literals. Providers and their dependencies use those values,
and GraphQL converts them to enum names at the output boundary. Each union
member records its tag or check method. Startup rejects incomplete definitions.

Regenerate prebuilt files after upgrading. Old direct root bindings lack
`resultMode` and retain JavaScript's automatic thenable resolution. Regeneration
lets Zelt distinguish synchronous data from a declared `PromiseLike`.
A legacy root binding whose output declares a `then` field requires a rebuild
before startup because it lacks this distinction.
TypeScript checks provider return types.
Zelt passes selected properties to dependent providers unchanged, preserving the
difference between an absent property and an explicit `undefined`. Private
properties have no GraphQL type. GraphQL applies output coercion and nullability
when a public field is selected. Model IDs and batch result keys must still
match the requested rows.

Replace `@ResolveField()` methods on models with
`@ResolveMultiField()` and return an object even for one field. Replace full
model results with an explicit Pick. For direct values, return the complete object
from the query or mutation.
Replace `gqlScalar<T>(name, codec)` with `gqlScalar(name, codec)` and annotate
the serializer parameter with `T`. Register each codec in `graphql({ scalars })`
and regenerate prebuilt files. This replaces `scalarResolver` and `scalarRefs`. The same scalar markers apply to direct outputs.
The generated module stores data only. Codecs come from the live endpoint.
Use the same scalar declaration for `GqlOutput` and endpoint registration.
The scalar name is the lookup key. TypeScript erases the codec's argument type,
so registering a different codec under that name can cause a runtime error.
A `GqlOutput` is serialized as a scalar even if its codec accepts a `ModelRef`.
Use a provider for such fields. A relation must return a model reference.

The [GraphQL guide](https://zeltjs.com/docs/graphql) defines the model contract,
nullability, batching behavior, and source examples. Legacy resolvers without
a provider retain their direct-value behavior. Model providers are code-first only.

## Output type names

Codegen uses the type returned by the TypeScript checker. When TypeScript
resolves `type Viewer = User` to `User`, both expose the same GraphQL type.
If `Viewer | User` resolves to just `User`, no union or runtime check is needed.
To expose a distinct object, declare a separate type such as
`interface Viewer extends User {}` and check the generated schema.

Named types are defined once, including recursive references. Each anonymous
projection gets a name at its own position. Two operations named `status`
can expose anonymous results as `QueryStatusPayload` and `MutationStatusPayload`.
A projected type such as `Pick<User, 'name'>` can be shared if TypeScript retains
a name for it. Distinct resolved types that request the same GraphQL name cause
a generation error.

Code-first reads public properties and getters as data. It never calls a
function stored in a field to compute the field value. Regenerate prebuilt
files to apply this behavior. Each object needs at least
one field. A single string literal, including `'active' | null`, maps to
String. Two or more string literals form an enum. The non-null type supplies
the name when available. Otherwise codegen uses a name retained on the
nullable type, then the field position. Enum values must remain unique after
normalization.

Regenerate prebuilt files and client types after upgrading. Check fragments
that mention erased aliases and client code that expected a one-value enum.

Codegen limits a schema to 10,000 distinct object types during inspection
and 10,000 generated object definitions. GraphQL outputs allow up to
256 nested lists. Nullable and optional wrappers do not count.
These limits bound recursive generic
instantiations and the expansion of anonymous projections.

## Code-first object unions

Declare the union once in TypeScript. Each member needs either a required
`__typename` literal matching its generated GraphQL name or a registered
`@IsTypeOf<T>()` method. A tag is runtime metadata and stays out of the SDL.

```ts
import { IsTypeOf, Query, Resolver } from '@zeltjs/graphql';

class Person {
  constructor(readonly id: string) {}
}
type Product = { __typename: 'Product'; id: string };
type Hit = Person | Product;

@Resolver()
class Search {
  @Query()
  search(): Hit[] {
    return [new Person('1'), { __typename: 'Product', id: '2' }];
  }

  @IsTypeOf<Person>()
  isPerson(value: unknown): boolean {
    return value instanceof Person;
  }
}
```

The method may live on any resolver registered on the endpoint. Its type
argument identifies one concrete union member. It takes one `unknown` and
returns `boolean` or `Promise<boolean>`. Define at most one check per object
type. If a member declares `__typename`, the property must be required even
when a check is registered. Checks run only for union values without a
tag. The first matching member in SDL order wins. Code-first sorts members
by name. Make checks mutually exclusive or return an explicit tag when a
value could match multiple types. A field returning a specific object type
needs no runtime type check.

Regenerate prebuilt files after migrating from field-based inference. A
union of `ModelRef<Model>` references is unsupported. Code-first GraphQL
methods cannot be overloaded. Only the method's outer return value may
be asynchronous. Resolve promises inside objects and lists before returning.

A method declared to always return a promise can return a `PromiseLike<T>`.
When a resolver can return either data or a promise, declare the async branch as `Promise<T>` and use a native promise
for its asynchronous branch. Zelt checks for native promises without reading
a synchronous row's `then` property. For a custom thenable, declare the method
as always asynchronous and wrap synchronous results in a promise.

## HTTP transport and dependencies

GET executes queries; POST executes queries and mutations. `graphql-http`
handles request parsing, media-type negotiation, and protocol responses.
Clients should send `Content-Type: application/json` for POST and use
`Accept: application/graphql-response+json` to distinguish GraphQL request
errors from execution results by HTTP status. Model batching is internal
and does not enable arrays of GraphQL HTTP requests.

GraphQL HTTP endpoints sort every field error into one of two kinds:

| Kind | What produces it |
|---|---|
| Public | Errors created by `graphqlError()`, `args(schema)` validation failures, and field or directive argument values that GraphQL rejects during execution |
| Internal | Everything else: thrown exceptions, rejected promises, `Error` values passed to GraphQL.js as field results or list items, and results that do not match the schema, such as `null` for a `String!` field |

A provider row supplies properties. A model reference supplies an ID.
Zelt reads those properties even when the object is an `Error`. If your
model exposes `message`, returning an `Error` as the row can publish its
message as data. Throw or reject to signal a failure.

A custom scalar codec receives its declared input unchanged, including an
`Error` instance used as data. The same value is available to dependent
providers. Only return data from the codec that clients may see.

Public errors reach the client as they are. Request parsing and validation
errors are reported before execution and are not field errors.

Return business outcomes as values defined in your GraphQL schema. For a
field failure that clients need to identify in `errors`, throw an error
created by `graphqlError()` with a stable code and a message safe to expose.

```ts
import { graphqlError } from '@zeltjs/graphql';

throw graphqlError({
  code: 'SERVICE_CONNECT_ERROR',
  message: 'Service is temporarily unavailable.',
});
```

The code appears in `errors[].extensions.code`.

The `internalErrors` option on `graphql()` selects how internal errors are
handled:

- `'mask'` (default): follow GraphQL's rules. Failed fields become `null`
  according to the schema's nullability, the response keeps partial data and
  each error's path, and Zelt logs the original error and replaces its public
  details with `INTERNAL_ERROR`. For example, when the second item of `users`
  fails, `[User]` returns `[userA, null]` and `[User!]` returns `null` for
  `users`; both report the path `["users", 1]`.
- `'rethrow'`: if the operation produced any internal error, Zelt discards
  the GraphQL response and passes the first internal error to your HTTP
  `@ErrorHandler`, which owns the entire HTTP response. Operations with only
  public errors still return a GraphQL response. This happens after
  execution, so writes already performed by a mutation still take effect.

By default, the selected mutation operation may request at most one root
mutation field. Root fields selected through fragments count. Fields merged
under the same response name count once, different aliases count separately,
and fields with `@skip` or `@include` count regardless of their conditions.
`__typename` is allowed alongside a mutation field. Requests over the limit
return `GRAPHQL_MUTATION_LIMIT_EXCEEDED` before running any resolver.
To allow multiple root mutation fields, pass `allowMultipleMutations: true`
to `graphql()`, `createGraphqlExecutor()`, or `executeGraphqlRequest()`.

The implementation uses maintained, MIT-licensed libraries rather than
reimplementing their responsibilities:

- `graphql` 17.1.0: schema validation and GraphQL execution, including
  fragments, directives, and null propagation. See the
  [17.1.0 release](https://github.com/graphql/graphql-js/releases/tag/v17.1.0).
- `graphql-http` 1.23.1: GraphQL-over-HTTP processing. See its
  [releases](https://github.com/graphql/graphql-http/releases).
- `dataloader` 2.2.3: batching and caching per root field. The release is
  older, but maintenance continued in
  [September 2026](https://github.com/graphql/dataloader/commit/65be452f5ffad3eede2d862dc26c96003fa87ef3).

These maintenance checks were performed on 2026-11-06. The runtime does not
require AsyncLocalStorage for batching: it captures Zelt's context and uses
an explicit portable scheduler. HTTP authentication, rate limits, and
application-specific resource limits remain application responsibilities.
If you call `createGraphqlExecutor()` or `executeGraphqlRequest()` directly,
the executor returns the original resolver error details to your application.

### Persisted queries

Pass a map of document IDs to GraphQL source strings to restrict an HTTP endpoint
to registered documents. You can use GraphQL Code Generator's `persisted-documents.json`
directly. Deploy the map with the server before clients start sending new IDs.

```ts
import documents from './persisted-documents.json' with { type: 'json' }

graphql({
  path: '/graphql',
  resolvers,
  persistedQueries: isProduction ? documents : undefined,
})
```

Send `{ "documentId": "viewer", "variables": { "id": "1" } }` by POST or
`GET /graphql?documentId=viewer` for a query without required variables.
Use the actual key from the map in place of `viewer`. Both methods support
`operationName` and `variables`. Unknown IDs and requests containing `query`
return HTTP 400. An empty map blocks all operations. Omit `persistedQueries`
or set it to `undefined` to accept regular GraphQL requests.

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

Use `Gql.Product` for plain data and `Gql.Query.product.Result` for resolver
results. The result type also accepts methods for fields without arguments,
including methods on nested objects. Use `Gql.Query.product.AsyncResult`
for a method that always returns a PromiseLike. Generated checks compare
the declared return type directly with these two alternatives. Regenerate
schema-first helpers before rebuilding with the updated checks.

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

- Output type support is intentionally narrow.
- Complex GraphQL interfaces are limited.
- Code-first supports custom scalar codecs and named unions experimentally.
- Model field providers use their output Pick for field names. Queries,
  mutations, relations and direct fields default to the method name.
- Named union members are sorted by name. Distinct members that resolve to
  the same GraphQL name are rejected.
- Field args use Standard Schema runtime validation and require a schema adapter
  for SDL generation.

### Schema-first

- Schema-first codegen currently supports built-in scalars, object types,
  `Query`, and `Mutation`.
- Runtime manifest generation, TypeScript helper generation, and resolver
  checks reject SDL declaring custom scalars, enums, unions, interfaces,
  or input objects before emitting artifacts. This includes unused declarations.
- Root `Query` and `Mutation` fields must have resolver bindings. Zelt reserves
  these types for operation roots. A field cannot return a root type directly,
  in a list, or through an abstract type.
- The TypeScript helper requires valid namespace and type names. It rejects
  inherited names such as `constructor` on root fields because namespace
  initialization would modify an inherited value. This restriction applies
  only when generating the helper and its checks.
- Object fields use GraphQL default field resolution. An argument-bearing
  field can hold a constant value or a method that receives the arguments
  for that selection. For example, `price({ currency })` can return a different
  price for each alias. Return objects with a callable `then` field synchronously.
  JavaScript calls that method during Promise resolution regardless of the
  GraphQL arguments. Use a data value such as `then: 'later'` in async results.
  For asynchronous nested methods return a native Promise. Wrap lazy queries
  with `Promise.resolve(query)` inside the method. Zelt cannot distinguish
  a structural Promise from ordinary data with the same methods. Resolve
  asynchronous properties before returning a data object.
- Generated `Gql.Query.<field>.args()` helpers are the main schema-first args
  API.
- User-facing `args<T>()` is intentionally not supported.

## Non-goals for this boundary

- New GraphQL feature support.
- Schema-first custom scalar, union, interface, enum, or input object support.
- Dev/watch codegen automation.
- Standard JSON Schema or vendor adapter registry.
- Zod adapter.
