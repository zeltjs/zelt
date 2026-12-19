# GraphQL output types

The output reader accepts a resolved TypeScript type. TypeScript evaluates
generic arguments, projections, intersections and indexed access. If it
erases an alias or collapses a union, Zelt uses the result as supplied.

The reader separates nullability at each level and checks scalar brands
before inspecting the shape. Named objects are registered before reading
their fields so recursive references can reuse them. Anonymous objects
are local to their field, with back references scoped to their ancestors.

Schema generation assigns names and detects collisions. Union membership
and `@IsTypeOf` use the same resolved object type as their key. A field
returning that object directly requires no runtime type check.

A `ModelRef<T>` is a leaf of the output type. The output reader records the
resolved target instead of expanding its properties. An object field, list
item or operation result can refer to the same model. Each target reserves
one schema name, and only the model declaration supplies its fields.
