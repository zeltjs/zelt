# GraphQL output declarations

## Usage

```ts
interface Base { id: string }
type Guest = Base
type Pair<A, B> = { first: A, second: B }
type Box<T> = { data: T }

type GuestFirst = Pair<Guest, Base>
type GuestLast = Pair<Base, Guest>
type Summary = Pick<Readonly<Box<Guest>>, 'data'>
```

The two named pairs expose `Guest` on different fields. Returning the two
specializations directly under the same GraphQL name `Pair` is a conflict.
`Summary.data` and `Box<Guest>['data']` both refer to `Guest`.

## Why declaration information travels with the checked type

TypeScript can share a resolved type across aliases. The checker supplies the
shape, including optionality. The declaration supplies names that would
otherwise disappear during substitution.

- `site.lib.ts` reads the effective arguments at each use. A default sees
  earlier parameters. An explicit argument sees the caller's bindings.
  Each slot records a declaration, nested slots, or the absence of an alias.
  Property and indexed access follow the original member declaration through
  projections and inheritance.
- `graph.lib.ts` assigns one identity per checked specialization and ordered
  argument tree. `main.ts` registers an object before reading its fields so
  recursive references can reuse it.
- `definitions.lib.ts` checks GraphQL names. Anonymous objects belong to
  their output positions. Union checks use the same identities as fields.

## Design decision

Comparing argument lists only when claiming a GraphQL name would be too late.
The reader may already have reused an object and skipped its fields. Recording
the argument tree up front costs space for nested arguments, but preserves
their positions before any reuse. Following property origins uses declaration
identity so the reader needs no list of utility types.

The regression cases in `identity.test.ts` exercise both field orders,
nested specializations, default arguments, recursion and composed projections.
