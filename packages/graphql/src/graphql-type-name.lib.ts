import type { TypeArgument, TypeName } from '@zeltjs/decorator-metadata/inspect';
import { match, P } from 'ts-pattern';
import { toGraphqlTypeName, toPascalParts } from './graphql-name.lib';

export const isNullish = (type: { readonly kind: string; readonly type?: unknown }): boolean =>
  type.kind === 'primitive' && (type.type === 'null' || type.type === 'undefined');

// TypeScript spells `boolean` inside a union as its two literals, `true | false`.
export const isBooleanLiterals = (
  types: readonly { readonly kind: string; readonly value?: unknown }[],
): boolean =>
  types.length === 2 &&
  types.some((type) => type.kind === 'literal' && type.value === true) &&
  types.some((type) => type.kind === 'literal' && type.value === false);

export const GRAPHQL_PRIMITIVE_NAMES: Readonly<Record<string, string | undefined>> = {
  string: 'String',
  number: 'Float',
  boolean: 'Boolean',
};

const unnameable = (owner: TypeName, argument: TypeArgument): string =>
  `Cannot name the GraphQL type for ${owner.text}: its type argument ${argument.text} has no name. Declare a named type for the argument and pass that instead.`;

const unresolved = (owner: TypeName, argument: TypeArgument): string =>
  `Cannot name the GraphQL type for ${owner.text}: its type argument ${argument.text} is a type parameter that is not resolved to a concrete type. Pass a concrete named type instead.`;

const nameLiteral = (value: string | number | boolean): string | undefined => {
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number') return /^\d+$/.test(String(value)) ? String(value) : undefined;
  const name = toPascalParts(value);
  return name.length > 0 ? name : undefined;
};

// The name of a generic type spells its type arguments, so a claimed argument that could not be
// read is reported where the type is named.
/** @throws {Error} */
const claimedTagOf = (argument: TypeArgument & { kind: 'opaque' }, owner: TypeName): string =>
  match(argument)
    .with({ tag: P.string }, ({ tag }) => tag)
    .with({ problem: P.string }, ({ problem }) => {
      throw new Error(
        `${problem} The type is a type argument of ${owner.name}, which the name of the GraphQL type spells.`,
      );
    })
    .exhaustive();

/** @throws {Error} */
const nameUnionArgument = (
  argument: TypeArgument & { kind: 'union' },
  owner: TypeName,
): string | undefined => {
  const nonNullish = argument.types.filter((member) => !isNullish(member));
  const single = nonNullish.length === 1 ? nonNullish[0] : undefined;
  const inner = isBooleanLiterals(nonNullish) ? 'Boolean' : single && nameArgument(single, owner);
  if (inner === undefined) return undefined;
  return nonNullish.length === argument.types.length ? inner : `${inner}OrNull`;
};

/** @throws {Error} */
const nameArgument = (argument: TypeArgument, owner: TypeName): string => {
  const name = match(argument)
    .with({ kind: 'reference' }, (a) => nameGraphqlType(a.name))
    .with({ kind: 'opaque' }, (a) => toGraphqlTypeName(claimedTagOf(a, owner)))
    .with({ kind: 'array' }, (a) => `${nameArgument(a.items, owner)}List`)
    .with({ kind: 'union' }, (a) => nameUnionArgument(a, owner))
    .with({ kind: 'primitive' }, (a) => GRAPHQL_PRIMITIVE_NAMES[a.type])
    .with({ kind: 'literal' }, (a) => nameLiteral(a.value))
    .with({ kind: 'typeParameter' }, () => {
      throw new Error(unresolved(owner, argument));
    })
    .with({ kind: 'other' }, () => undefined)
    .exhaustive();
  if (name === undefined) throw new Error(unnameable(owner, argument));
  return name;
};

/**
 * Names a declared type by its own name followed by the names of its type arguments in declared
 * order, so every instantiation of a generic gets its own GraphQL type. Two different types may
 * get one name; telling them apart is the caller's job, by `TypeName.identity`.
 * @throws {Error}
 */
export function nameGraphqlType(typeName: TypeName): string {
  const parts = typeName.typeArguments.map((argument) => nameArgument(argument, typeName));
  return `${toGraphqlTypeName(typeName.name)}${parts.join('')}`;
}

export const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareLists = <T>(a: readonly T[], b: readonly T[], compare: (x: T, y: T) => number) => {
  for (const [index, item] of a.entries()) {
    const other = b[index];
    if (other === undefined) return 1;
    const order = compare(item, other);
    if (order !== 0) return order;
  }
  return a.length < b.length ? -1 : 0;
};

// A union lists its members in the order the checker met them.
const compareUnions = (a: readonly TypeArgument[], b: readonly TypeArgument[]): number =>
  compareLists(a.toSorted(compareArguments), b.toSorted(compareArguments), compareArguments);

function compareArguments(a: TypeArgument, b: TypeArgument): number {
  if (a.kind !== b.kind) return compareCodeUnits(a.kind, b.kind);
  return match([a, b] as const)
    .with([{ kind: 'reference' }, { kind: 'reference' }], ([x, y]) =>
      compareTypeNames(x.name, y.name),
    )
    .with([{ kind: 'array' }, { kind: 'array' }], ([x, y]) => compareArguments(x.items, y.items))
    .with([{ kind: 'union' }, { kind: 'union' }], ([x, y]) => compareUnions(x.types, y.types))
    .otherwise(() => compareCodeUnits(a.text, b.text));
}

/**
 * Orders declared types by their name, their declaration and their type arguments, the same way
 * whatever order the checker met them in. Their spelling cannot order them: the checker truncates
 * a long one, so two different types can be spelled alike.
 */
export function compareTypeNames(a: TypeName, b: TypeName): number {
  if (a.identity === b.identity) return 0;
  return (
    compareCodeUnits(a.name, b.name) ||
    compareCodeUnits(a.declaration, b.declaration) ||
    compareLists(a.typeArguments, b.typeArguments, compareArguments)
  );
}
