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
- runtime metadata such as enum and union mappings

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
- `QueryData`
- `Mutation`
- `ResolveField`
- `ResolveMultiField`
- `Relation`
- `args()`
- `gqlScalar()`
- `GqlOutput`

`graphql({ path, resolvers, scalars?, schema? })` declares the endpoint.
`scalars` lists the custom scalars the resolvers' return types use. Whether the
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

## Direct query data

Use `@QueryData()` for a query that returns values directly, without model IDs
or field providers:

```ts
import { QueryData, Resolver } from '@zeltjs/graphql';

@Resolver()
class StatusResolver {
  @QueryData()
  health() {
    return { status: true };
  }
}
```

Code-first generates the output type from the return type. Supported scalar,
object, array, nullable, and Promise return types follow the existing output
rules. `args(schema)` and an explicit field name (`@QueryData('health')`)
work as with `@Query()`. A returned `id` is ordinary data and does not trigger
model resolution. `@QueryData()` and model operations may share a resolver
class. In schema-first mode it binds a root Query field in the supplied SDL.

## Output type names

A GraphQL output type is named after the TypeScript type it comes from.

- A declared type (type alias, interface, or class) keeps its own name wherever
  it appears: `Owner.user: User` is `User`.
- A generic type appends the names of its type arguments in declared order:
  `Page<User>` is `PageUser`, `Result<User, NotFound>` is `ResultUserNotFound`.
  Declared types contribute their GraphQL name, `string`/`number`/`boolean`
  contribute `String`/`Float`/`Boolean`, string, non-negative integer and
  boolean literals contribute their value (`'paid'` is `Paid`), `T[]` adds
  `List`, and `T | null` adds `OrNull`. Any other type argument is a build
  error; declare a named type for it. An alias of an instantiation is a
  declared type of its own: `type UserPage = Page<User>` is `UserPage`.
- Inline object types and string literal unions are named by the path that
  reaches them (`Order.shipping` is `OrderShipping`). A string literal union
  that a root field or a `@ResolveField()` returns under an alias is named
  after the alias as a declared type is: `Flag<'on'>` is `FlagOn`.
- Two different TypeScript types never share a GraphQL type. A name collision,
  such as two `User` types from different modules, is a build error that
  reports both declarations. `Query`, `Mutation` and `Subscription` are
  reserved for the root types.
- A declared type is defined once and can refer to itself:
  `type Category = { children: Category[] }` publishes `[Category!]!`.

A union of two or more object types becomes a GraphQL union. Declare it as a
type alias (`type Pet = Cat | Dog`) and declare every member as a named type;
an inline `Cat | Dog` is a build error. The name survives `Promise`, an alias
of `Promise`, `| null`, arrays, optional properties, and inferred return
types. Members are listed by name in code-unit order (uppercase before
lowercase), and instantiations of one generic by their type arguments.
The runtime picks the member whose required, non-getter properties are all own
properties of the returned value. The build fails when a value of one member
can match another member as well, which happens when the first member declares
every such property of the other, required or optional. The build sees only
declared properties: TypeScript accepts a value with more properties than its
type declares, such as an object first assigned to a variable or an instance
of a subclass, and a value that also carries every identifying field of another member matches both, so
that request fails. Picking a member by a
discriminant literal is not implemented.

A custom scalar takes three steps: declare it,
`export const MoneyScalar = gqlScalar('Money', { serialize: (value: Cents) => value.cents })`,
use `GqlOutput<typeof MoneyScalar>` as its type, and register it on the
endpoint, `graphql({ path, resolvers, scalars: [MoneyScalar] })`. `GqlOutput`
marks the value type with the scalar's name and value type (editors show
`Cents & { __zeltGraphqlScalar?: GqlScalarMark<"Money", Cents>; }`), and the
build reads the marker from the type TypeScript resolves: a field is published
as the scalar wherever its type is still `GqlOutput<typeof Scalar>`, including
type arguments, aliases, mapped types, and inferred return types. Where
TypeScript yields the plain value type (`as string`, concatenation), the plain
type is published. Every scalar the types use is registered in `scalars`: the
type says which scalar a value is, and the endpoint holds the codec, as it
holds the resolvers. A scalar that is not registered is a build error, and so
are two registered scalars of one name. A scalar is its name: a value marked
`product-id` is a build error when the endpoint registers `ProductId` instead,
though both become the GraphQL name `ProductId`, and the build does not compare
the registered codec's value type with the marker's. Published values of one
scalar name whose value types are not all assignable to one another are a
build error. A marked type is published as the scalar while it is assignable to the
scalar's value type and adds no property to an object value that the value type
does not take (a declared property, any property under a string index
signature, or a numeric one under a number index signature), so a narrowed
part of a union value type and a branded primitive stay the scalar. A type
that adds a property to an object value (a spread, an intersection or
interface) is a build error: declare a type that holds the scalar value in a
property. `Partial` and `Omit`, which are no longer assignable to the value
type, are build errors as well. A marker that cannot be read is reported where
the type is published, and a type the schema does not publish, such as that of
an unused parameter, has no effect. A union of different scalars is a build error. The
manifest lists the published custom scalars in `scalarNames`, and startup fails
when one of them is not registered, also when the executor is given no
`scalars`. Schema-first endpoints do not support custom scalars:
`zelt graphql codegen` rejects a schema whose fields use one, and a
schema-first manifest lists none.
`ID` is read the same way, in resolver return types as well as in models, and
is not registered.

A `@ResolveField()` parent that is not a model must be an object type that a
query, mutation, or field returns. The build validates the generated SDL as a GraphQL schema, so a
schema without a `Query` field is a build error.

Breaking renames: nested declared types drop their path name (`OwnerUser`
becomes `User`), generic types gain their type arguments (`Page` becomes
`PageUser`), a declared or inferred return type no longer falls back to
`<Field>Payload` or `Object`, some enum names change, and union members and
enum values are sorted. Inputs that used to be merged into one type are build errors.
`gqlScalar<string>('ProductId', ...)` becomes
`gqlScalar('ProductId', { serialize: (value: string) => value })`, every scalar
is passed to its endpoint as `graphql({ scalars: [...] })`, and fields
that published a scalar's underlying type through a type argument now publish
the scalar. The `scalarResolver` build option is removed, and the generated
runtime module no longer imports application modules. The
[GraphQL guide](https://zeltjs.com/docs/graphql#output-type-names) lists every
case and the rules for custom scalars. Regenerate prebuilt output and update
client operations after upgrading.

`typeInfoToGraphqlType` from `@zeltjs/graphql/codegen` follows the same rules:
its `nameHint` now names only inline object types and string literal unions,
and is ignored for a type that carries a declared name.

## Model IDs and field providers

GraphQL scalar names follow the declared TypeScript type. After upgrading,
`id: string` generates `String!` instead of the previously inferred `ID!`.
To keep `ID!`, import `ID` from `@zeltjs/graphql` and declare `id: ID`.
`ID<T extends string = string>` keeps the brand of a branded string (for example
`id: ID<UserId>`). Other branded strings and numbers map to `String` and `Float`.
Regenerate prebuilt output and check client operations and schema compatibility
when migrating an existing endpoint.

Declare public fields and private resolution properties in a named model.
`@ResolveField()` and `@Relation()` resolve declared fields; `@ResolveMultiField()`
may supply several properties together. It is optional when fields need only the ID. Queries
and `@Relation()` methods return `Pick<Model, 'id'>`; the runtime
hydrates data for those IDs through an operation-local DataLoader. All three
method kinds use the same contract: a single parent returns its result,
and an array of parents returns a Map from parent ID to each result. Both
forms may return a value or a Promise for the whole result. Batch parent
Picks must include `id`. `@ResolveField()` may be async and may perform I/O,
just like a relation or provider. Single-parent I/O can cause N+1; choosing
that form is permitted and does not produce a build warning.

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
Write `Pick<Model, keys>` directly; a `Pick` reached through another type alias
or a custom generic is reported as a build error.
Single providers still cache by model and ID
within an operation, but distinct IDs invoke them individually.

Regenerate prebuilt output after upgrading: provider and computed-field
metadata now record their invocation mode, and computed metadata records
the per-parent result type. Incomplete older model metadata is rejected.

The [GraphQL guide](https://zeltjs.com/docs/graphql) defines the model contract,
nullability, batching behavior, and source examples. Legacy resolvers without
a provider retain their direct-value behavior. Model providers are code-first
only; dynamic column projection and computed-field dependencies are outside
this initial scope.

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
- `dataloader` 2.2.3: operation-local batching and caching. The release is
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

- Output type support is intentionally narrow.
- Complex GraphQL interfaces are limited.
- Code-first supports custom scalar codecs and named unions experimentally.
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
