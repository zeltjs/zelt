import { match, P } from 'ts-pattern';
import type { AnyGqlScalar } from './gql-scalar.lib';

export type GraphqlScalarRef = {
  readonly modulePath: string;
  readonly exportName: string;
};

/** A TypeScript type that carries a name of its own. */
export type DeclaredType = {
  /** Opaque: equal for two types exactly when they are the same TypeScript type. */
  readonly identity: string;
  /** The type as written and where it is declared, for messages. */
  readonly label: string;
};

export type ObjectOwner = {
  kind: 'object';
  /** Where the type was first published, for a message about the type as a whole. */
  readonly path: string;
  /** Absent for an inline object type, which is told apart by its property names instead. */
  readonly declared: DeclaredType | undefined;
  readonly properties: readonly string[];
  readonly fields: Map<string, string>;
};

export type UnionOwner = {
  kind: 'union';
  readonly declared: DeclaredType;
  /** The fields that identify each member at runtime, by member name. */
  readonly members: Map<string, readonly string[]>;
};

export type EnumOwner = {
  kind: 'enum';
  /** The GraphQL value of each TypeScript literal, in declared order. */
  readonly values: ReadonlyMap<string, string>;
};

export type ScalarOwner = {
  kind: 'scalar';
  readonly ref: GraphqlScalarRef;
  readonly scalar: AnyGqlScalar;
  /** The variable that declares the scalar, when the annotation resolves to one. */
  readonly declaration: string | undefined;
};

type ClaimedOwner = ObjectOwner | UnionOwner | EnumOwner | ScalarOwner;

type ReservedOwner = { kind: 'root' } | { kind: 'builtin' };

type GraphqlTypeOwner = ReservedOwner | { kind: 'model' } | ClaimedOwner;

/** Every GraphQL type kind shares one namespace, so one map says who owns each name. */
export type GraphqlTypeRegistry = Map<string, GraphqlTypeOwner>;

const ROOT_TYPE_NAMES = ['Query', 'Mutation', 'Subscription'];

const BUILT_IN_SCALAR_NAMES = ['String', 'Float', 'Int', 'Boolean', 'ID'];

const ownedBy = (names: readonly string[], owner: GraphqlTypeOwner): [string, GraphqlTypeOwner][] =>
  names.map((name) => [name, owner]);

export const createGraphqlTypeRegistry = (modelNames: ReadonlySet<string>): GraphqlTypeRegistry =>
  new Map<string, GraphqlTypeOwner>([
    ...ownedBy(BUILT_IN_SCALAR_NAMES, { kind: 'builtin' }),
    ...ownedBy(ROOT_TYPE_NAMES, { kind: 'root' }),
    ...ownedBy([...modelNames], { kind: 'model' }),
  ]);

export const isSameSet = (left: readonly string[], right: readonly string[]): boolean => {
  const names = new Set(left);
  return names.size === new Set(right).size && right.every((name) => names.has(name));
};

export const describeShape = (propertyNames: readonly string[]): string =>
  propertyNames.length > 0 ? `{ ${propertyNames.join(', ')} }` : '{}';

const UNNAMED_OBJECT = 'an unnamed object type';

// Two types can be written alike and still differ: a type argument may come from another
// declaration of the same name, and a type declared inside a generic function or class is a
// different type for every instantiation.
const differentTypes = (name: string, holder: DeclaredType, candidate: DeclaredType): string =>
  holder.label === candidate.label
    ? `GraphQL type name conflict: ${name} names two different types that are both written ${holder.label}. TypeScript treats them as two types: a type argument comes from another declaration of the same name, or the type is declared inside a generic function or class and is instantiated with different types. Rename one of the types they refer to, or declare the type at module level and pass the type as a type argument.`
    : `GraphQL type name conflict: ${name} names both ${holder.label} and ${candidate.label}`;

const describeOwner = (owner: ObjectOwner | UnionOwner): string =>
  owner.declared?.label ?? UNNAMED_OBJECT;

const differentKinds = (
  name: string,
  holder: ObjectOwner | UnionOwner,
  candidate: ObjectOwner | UnionOwner,
): string =>
  `GraphQL type name conflict: ${name} names both ${describeOwner(holder)} and ${describeOwner(candidate)}`;

const sameDeclaredType = (
  name: string,
  holder: DeclaredType,
  candidate: DeclaredType,
): string | undefined =>
  holder.identity === candidate.identity ? undefined : differentTypes(name, holder, candidate);

// An unnamed object type has no identity to compare, so two of them share a path name only when
// they declare the same properties; the field types are then compared as the fields are added.
const sameUnnamedObject = (
  name: string,
  holder: ObjectOwner,
  candidate: ObjectOwner,
): string | undefined =>
  isSameSet(holder.properties, candidate.properties)
    ? undefined
    : `GraphQL type name conflict: ${name} names two different unnamed object types, ${describeShape(holder.properties)} and ${describeShape(candidate.properties)}. Declare each as a named type.`;

const objectConflict = (
  name: string,
  holder: ObjectOwner,
  candidate: ObjectOwner,
): string | undefined => {
  if (holder.declared && candidate.declared) {
    return sameDeclaredType(name, holder.declared, candidate.declared);
  }
  if (!holder.declared && !candidate.declared) return sameUnnamedObject(name, holder, candidate);
  return differentKinds(name, holder, candidate);
};

const describeLiterals = (owner: EnumOwner): string =>
  [...owner.values.keys()].map((literal) => JSON.stringify(literal)).join(' | ');

// The runtime converts a resolver's value by its TypeScript literal, so an enum is the same enum
// only when every literal maps to the same GraphQL value.
const enumConflict = (name: string, holder: EnumOwner, candidate: EnumOwner): string | undefined =>
  holder.values.size === candidate.values.size &&
  [...candidate.values].every(([literal, value]) => holder.values.get(literal) === value)
    ? undefined
    : `Duplicate GraphQL enum with incompatible values: ${name} holds ${describeLiterals(holder)} in one place and ${describeLiterals(candidate)} in another`;

// Sameness is decided by the declaring variable. The import path stands in for it only when an
// annotation could not be resolved to a declaration.
const isSameScalar = (left: ScalarOwner, right: ScalarOwner): boolean =>
  left.declaration !== undefined && right.declaration !== undefined
    ? left.declaration === right.declaration
    : left.ref.modulePath === right.ref.modulePath && left.ref.exportName === right.ref.exportName;

const describeScalar = (scalar: ScalarOwner): string =>
  scalar.declaration ?? `${scalar.ref.exportName} (${scalar.ref.modulePath})`;

const scalarConflict = (
  name: string,
  holder: ScalarOwner,
  candidate: ScalarOwner,
): string | undefined =>
  isSameScalar(holder, candidate)
    ? undefined
    : `GraphQL scalar name conflict: ${name} names both ${describeScalar(holder)} and ${describeScalar(candidate)}`;

const describeCandidate = (candidate: ClaimedOwner): string =>
  candidate.kind === 'object' || candidate.kind === 'union'
    ? describeOwner(candidate)
    : `the ${candidate.kind}`;

// The message has to say how to get out: the name comes from the TypeScript declaration, and an
// alias of an object type keeps the name of the type it stands for.
const reservedName = (name: string, holder: ReservedOwner, candidate: ClaimedOwner): string => {
  const reason =
    holder.kind === 'root'
      ? 'GraphQL reserves Query, Mutation and Subscription for the root operation types'
      : `${name} is a built-in GraphQL scalar`;
  const advice =
    candidate.kind === 'object' && candidate.declared
      ? `Rename the type, or declare an interface of another name that extends it (interface Other extends ${name} {}) and return that.`
      : 'Give it another name.';
  return `GraphQL type name conflict: ${describeCandidate(candidate)} cannot be published as ${name}. ${reason}. ${advice}`;
};

// Decides whether a claim on a taken name comes from the same owner. Sameness is never decided
// by the name: two TypeScript types that would share a GraphQL name are rejected instead of
// having their fields merged.
const conflictBetween = (
  name: string,
  holder: GraphqlTypeOwner,
  candidate: ClaimedOwner,
): string | undefined =>
  match([holder, candidate])
    .with([{ kind: 'object' }, { kind: 'object' }], ([h, c]) => objectConflict(name, h, c))
    .with([{ kind: 'union' }, { kind: 'union' }], ([h, c]) =>
      sameDeclaredType(name, h.declared, c.declared),
    )
    .with(
      [{ kind: 'object' }, { kind: 'union' }],
      [{ kind: 'union' }, { kind: 'object' }],
      ([h, c]) => differentKinds(name, h, c),
    )
    .with([{ kind: 'enum' }, { kind: 'enum' }], ([h, c]) => enumConflict(name, h, c))
    .with([{ kind: 'scalar' }, { kind: 'scalar' }], ([h, c]) => scalarConflict(name, h, c))
    .with([{ kind: 'root' }, P._], [{ kind: 'builtin' }, P._], ([h, c]) => reservedName(name, h, c))
    .otherwise(
      () =>
        `GraphQL type name conflict: ${name} is used as both ${holder.kind} and ${candidate.kind}`,
    );

/**
 * Claims a GraphQL name. A free name goes to `candidate`. A taken name stays with its holder,
 * which is returned, when the candidate is the same owner. Anything else is an error: a name is
 * never rewritten on conflict, because a silently renamed type would break existing clients.
 * @throws {Error}
 */
export const claimGraphqlTypeName = (
  registry: GraphqlTypeRegistry,
  name: string,
  candidate: ClaimedOwner,
): GraphqlTypeOwner | undefined => {
  const holder = registry.get(name);
  if (!holder) {
    registry.set(name, candidate);
    return undefined;
  }
  const conflict = conflictBetween(name, holder, candidate);
  if (conflict !== undefined) throw new Error(conflict);
  return holder;
};

export type GraphqlTypeOwners = {
  readonly scalars: [string, ScalarOwner][];
  readonly objects: [string, ObjectOwner][];
  readonly enums: [string, EnumOwner][];
  readonly unions: [string, UnionOwner][];
};

/** The owners that publish a definition, by kind, each in the order its name was claimed. */
export const graphqlTypeOwners = (registry: GraphqlTypeRegistry): GraphqlTypeOwners => {
  const owners: GraphqlTypeOwners = { scalars: [], objects: [], enums: [], unions: [] };
  for (const [name, owner] of registry) {
    match(owner)
      .with({ kind: 'scalar' }, (scalar) => owners.scalars.push([name, scalar]))
      .with({ kind: 'object' }, (object) => owners.objects.push([name, object]))
      .with({ kind: 'enum' }, (enumeration) => owners.enums.push([name, enumeration]))
      .with({ kind: 'union' }, (union) => owners.unions.push([name, union]))
      .with({ kind: 'root' }, { kind: 'builtin' }, { kind: 'model' }, () => undefined)
      .exhaustive();
  }
  return owners;
};
