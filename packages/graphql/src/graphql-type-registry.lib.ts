import type { AnyGqlScalar } from './gql-scalar.lib';
import { compareCodeUnits, toEnumValue, toGraphqlTypeName } from './graphql-name.lib';

export type GraphqlScalarRef = {
  readonly modulePath: string;
  readonly exportName: string;
};

export type GraphqlTypeRef = {
  readonly type: string;
  readonly nullable: boolean;
  readonly enumMapping?: Readonly<Record<string, string>>;
};

export type UnionMemberLiterals = Readonly<Record<string, string | number | boolean>>;

export type UnionMemberRegistration = {
  readonly name: string;
  readonly fields: readonly string[];
  readonly literals: UnionMemberLiterals;
};

type ScalarOwner = {
  kind: 'scalar';
  readonly name: string;
  readonly ref?: GraphqlScalarRef;
  readonly scalar?: AnyGqlScalar;
};

type ObjectOwner = {
  kind: 'object';
  readonly name: string;
  readonly identity: string | undefined;
  readonly label: string;
  readonly fields: Map<string, string>;
};

type EnumOwner = {
  kind: 'enum';
  readonly name: string;
  readonly values: readonly string[];
  readonly mapping: Readonly<Record<string, string>>;
};

type UnionOwner = {
  kind: 'union';
  readonly name: string;
  readonly identity: string | undefined;
  readonly label: string;
  readonly members: readonly string[];
};

type ReservedOwner = {
  readonly kind: 'builtin' | 'model';
  readonly name: string;
};

export type GraphqlRegisteredOwner =
  | ReservedOwner
  | ScalarOwner
  | ObjectOwner
  | EnumOwner
  | UnionOwner;

export type GraphqlTypeRegistry = {
  readonly owners: Map<string, GraphqlRegisteredOwner>;
  readonly identityToName: Map<string, string>;
  readonly enumFields: Map<string, Map<string, Readonly<Record<string, string>>>>;
  readonly unionFields: Map<string, Map<string, readonly string[]>>;
  readonly unionLiterals: Map<string, Map<string, UnionMemberLiterals>>;
  readonly warnings: string[];
  readonly seenWarnings: Set<string>;
  readonly onWarning?: (warning: string) => void;
};

const BUILT_IN_TYPE_NAMES = [
  'String',
  'Float',
  'Int',
  'Boolean',
  'ID',
  'Query',
  'Mutation',
  'Subscription',
];

export const createGraphqlTypeRegistry = (
  modelNames: ReadonlySet<string> = new Set(),
  onWarning?: (warning: string) => void,
): GraphqlTypeRegistry => {
  const owners = new Map<string, GraphqlRegisteredOwner>();
  for (const name of BUILT_IN_TYPE_NAMES) {
    owners.set(name, { kind: 'builtin', name });
  }
  for (const name of modelNames) {
    if (owners.has(name)) continue;
    owners.set(name, { kind: 'model', name });
  }
  return {
    owners,
    identityToName: new Map(),
    enumFields: new Map(),
    unionFields: new Map(),
    unionLiterals: new Map(),
    warnings: [],
    seenWarnings: new Set(),
    ...(onWarning !== undefined ? { onWarning } : {}),
  };
};

export const warnGraphqlWidening = (registry: GraphqlTypeRegistry, message: string): void => {
  if (registry.seenWarnings.has(message)) return;
  registry.seenWarnings.add(message);
  registry.warnings.push(message);
  registry.onWarning?.(message);
};

export const renderGraphqlTypeRef = (ref: {
  readonly type: string;
  readonly nullable: boolean;
}): string => (ref.nullable ? ref.type : `${ref.type}!`);

const describeOwner = (owner: GraphqlRegisteredOwner): string => {
  if (owner.kind === 'object' || owner.kind === 'union') {
    return `${owner.kind} (${owner.label})`;
  }
  return owner.kind;
};

/** @throws {Error} */
function throwNameConflict(
  name: string,
  existing: GraphqlRegisteredOwner,
  incoming: string,
): never {
  throw new Error(
    `GraphQL type name conflict: ${name} is used as both ${describeOwner(existing)} and ${incoming}`,
  );
}

const isSameScalarRef = (
  a: GraphqlScalarRef | undefined,
  b: GraphqlScalarRef | undefined,
): boolean => a?.modulePath === b?.modulePath && a?.exportName === b?.exportName;

/** @throws {Error} */
export const claimGraphqlScalar = (
  registry: GraphqlTypeRegistry,
  rawName: string,
  entry: { readonly ref?: GraphqlScalarRef; readonly scalar?: AnyGqlScalar } = {},
): GraphqlTypeRef => {
  const name = toGraphqlTypeName(rawName);
  const existing = registry.owners.get(name);
  if (existing) {
    if (existing.kind !== 'scalar') throwNameConflict(name, existing, 'scalar');
    if (!isSameScalarRef(existing.ref, entry.ref)) {
      throw new Error(`Duplicate GraphQL scalar with incompatible refs: ${name}`);
    }
    return { type: name, nullable: false };
  }
  registry.owners.set(name, { kind: 'scalar', name, ...entry });
  return { type: name, nullable: false };
};

export type BuildEnumValuesResult =
  | {
      kind: 'ok';
      readonly values: readonly string[];
      readonly mapping: Readonly<Record<string, string>>;
    }
  | { kind: 'unrepresentable'; readonly reason: string };

export const buildEnumValues = (literals: readonly string[]): BuildEnumValuesResult => {
  const sortedLiterals = [...new Set(literals)].toSorted(compareCodeUnits);
  const byEnumValue = new Map<string, string>();
  const pairs: [string, string][] = [];
  for (const literal of sortedLiterals) {
    const enumValue = toEnumValue(literal);
    if (!enumValue) {
      return {
        kind: 'unrepresentable',
        reason: `string literal ${JSON.stringify(literal)} has no valid GraphQL enum identifier characters`,
      };
    }
    const prior = byEnumValue.get(enumValue);
    if (prior !== undefined && prior !== literal) {
      return {
        kind: 'unrepresentable',
        reason: `string literals ${JSON.stringify(prior)} and ${JSON.stringify(literal)} both normalize to GraphQL enum value ${enumValue}`,
      };
    }
    byEnumValue.set(enumValue, literal);
    pairs.push([literal, enumValue]);
  }
  const values = [...byEnumValue.keys()].toSorted(compareCodeUnits);
  return { kind: 'ok', values, mapping: Object.fromEntries(pairs) };
};

const isSameStringSet = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((item) => set.has(item));
};

/** @throws {Error} */
export const claimGraphqlEnum = (
  registry: GraphqlTypeRegistry,
  rawName: string,
  values: readonly string[],
  mapping: Readonly<Record<string, string>>,
): GraphqlTypeRef => {
  const name = toGraphqlTypeName(rawName);
  const existing = registry.owners.get(name);
  if (existing) {
    if (existing.kind !== 'enum') throwNameConflict(name, existing, 'enum');
    if (!isSameStringSet(existing.values, values)) {
      throw new Error(`Duplicate GraphQL enum with incompatible values: ${name}`);
    }
    return { type: name, nullable: false, enumMapping: mapping };
  }
  registry.owners.set(name, { kind: 'enum', name, values, mapping });
  return { type: name, nullable: false, enumMapping: mapping };
};

export type ClaimedObject = {
  readonly name: string;
  readonly fields: Map<string, string>;
  readonly alreadyDefined: boolean;
};

const findObjectByIdentity = (
  registry: GraphqlTypeRegistry,
  identity: string | undefined,
): ClaimedObject | undefined => {
  if (identity === undefined) return undefined;
  const knownName = registry.identityToName.get(identity);
  const knownOwner = knownName ? registry.owners.get(knownName) : undefined;
  if (knownOwner?.kind !== 'object') return undefined;
  return { name: knownOwner.name, fields: knownOwner.fields, alreadyDefined: true };
};

/** @throws {Error} */
export const claimGraphqlObject = (
  registry: GraphqlTypeRegistry,
  rawName: string,
  identity: string | undefined,
  label: string,
): ClaimedObject => {
  const byIdentity = findObjectByIdentity(registry, identity);
  if (byIdentity) return byIdentity;
  const name = toGraphqlTypeName(rawName);
  const existing = registry.owners.get(name);
  if (existing) {
    if (existing.kind !== 'object' || identity === undefined || existing.identity !== identity) {
      throwNameConflict(name, existing, `object (${label})`);
    }
    return { name, fields: existing.fields, alreadyDefined: true };
  }
  const fields = new Map<string, string>();
  registry.owners.set(name, { kind: 'object', name, identity, label, fields });
  if (identity !== undefined) registry.identityToName.set(identity, name);
  return { name, fields, alreadyDefined: false };
};

/** @throws {Error} */
export const addFieldToObject = (
  fields: Map<string, string>,
  objectName: string,
  fieldName: string,
  renderedType: string,
): void => {
  const existing = fields.get(fieldName);
  if (existing !== undefined && existing !== renderedType) {
    throw new Error(`Duplicate GraphQL field with incompatible type: ${objectName}.${fieldName}`);
  }
  fields.set(fieldName, renderedType);
};

/** @throws {Error} */
const assertCompatibleExistingUnion = (
  name: string,
  existing: GraphqlRegisteredOwner,
  identity: string | undefined,
  label: string,
  memberNames: readonly string[],
): void => {
  if (existing.kind !== 'union') throwNameConflict(name, existing, `union (${label})`);
  if (existing.identity !== undefined && identity !== undefined && existing.identity !== identity) {
    throwNameConflict(name, existing, `union (${label})`);
  }
  if (!isSameStringSet(existing.members, memberNames)) {
    throw new Error(`Duplicate GraphQL union with incompatible members: ${name}`);
  }
};

/** @throws {Error} */
export const claimGraphqlUnion = (
  registry: GraphqlTypeRegistry,
  rawName: string,
  identity: string | undefined,
  label: string,
  members: readonly UnionMemberRegistration[],
): GraphqlTypeRef => {
  const sorted = [...members].toSorted((a, b) => compareCodeUnits(a.name, b.name));
  const memberNames = sorted.map((m) => m.name);
  const name = toGraphqlTypeName(rawName);
  const existing = registry.owners.get(name);
  if (existing) {
    assertCompatibleExistingUnion(name, existing, identity, label, memberNames);
    return { type: name, nullable: false };
  }
  registry.owners.set(name, { kind: 'union', name, identity, label, members: memberNames });
  if (identity !== undefined) registry.identityToName.set(identity, name);
  registry.unionFields.set(name, new Map(sorted.map((m) => [m.name, m.fields])));
  const literalsEntries = sorted.flatMap((m) =>
    Object.keys(m.literals).length > 0 ? [[m.name, m.literals] as const] : [],
  );
  if (literalsEntries.length > 0) {
    registry.unionLiterals.set(name, new Map(literalsEntries));
  }
  return { type: name, nullable: false };
};

export const recordGraphqlEnumField = (
  registry: GraphqlTypeRegistry,
  objectName: string,
  fieldName: string,
  mapping: Readonly<Record<string, string>> | undefined,
): void => {
  if (!mapping) return;
  const fields =
    registry.enumFields.get(objectName) ?? new Map<string, Readonly<Record<string, string>>>();
  fields.set(fieldName, mapping);
  registry.enumFields.set(objectName, fields);
};

export const renderRegisteredGraphqlDefinitions = (
  registry: GraphqlTypeRegistry,
): readonly string[] => {
  const scalars: string[] = [];
  const objects: string[] = [];
  const enums: string[] = [];
  const unions: string[] = [];
  for (const owner of registry.owners.values()) {
    if (owner.kind === 'scalar') scalars.push(`scalar ${owner.name}`);
    if (owner.kind === 'object') {
      const lines = [...owner.fields.entries()].map(([field, type]) => `  ${field}: ${type}`);
      objects.push(`type ${owner.name} {\n${lines.join('\n')}\n}`);
    }
    if (owner.kind === 'enum') {
      const lines = owner.values.map((v) => `  ${v}`);
      enums.push(`enum ${owner.name} {\n${lines.join('\n')}\n}`);
    }
    if (owner.kind === 'union') {
      unions.push(`union ${owner.name} = ${owner.members.join(' | ')}`);
    }
  }
  return [...scalars, ...objects, ...enums, ...unions];
};

export const buildRegistryEnumFields = (
  registry: GraphqlTypeRegistry,
): Record<string, Record<string, Readonly<Record<string, string>>>> =>
  Object.fromEntries(
    [...registry.enumFields.entries()].map(([typeName, fields]) => [
      typeName,
      Object.fromEntries(fields.entries()),
    ]),
  );

export const buildRegistryScalarRefs = (
  registry: GraphqlTypeRegistry,
): Record<string, GraphqlScalarRef> => {
  const entries: [string, GraphqlScalarRef][] = [];
  for (const owner of registry.owners.values()) {
    if (owner.kind === 'scalar' && owner.ref) entries.push([owner.name, owner.ref]);
  }
  return Object.fromEntries(entries);
};

export const buildRegistryScalars = (
  registry: GraphqlTypeRegistry,
): Record<string, AnyGqlScalar> => {
  const entries: [string, AnyGqlScalar][] = [];
  for (const owner of registry.owners.values()) {
    if (owner.kind === 'scalar' && owner.scalar) entries.push([owner.name, owner.scalar]);
  }
  return Object.fromEntries(entries);
};

export const buildRegistryUnions = (
  registry: GraphqlTypeRegistry,
): Record<string, Record<string, string[]>> =>
  Object.fromEntries(
    [...registry.unionFields.entries()].map(([unionName, members]) => [
      unionName,
      Object.fromEntries([...members.entries()].map(([member, fields]) => [member, [...fields]])),
    ]),
  );

export const buildRegistryUnionLiterals = (
  registry: GraphqlTypeRegistry,
): Record<string, Record<string, UnionMemberLiterals>> =>
  Object.fromEntries(
    [...registry.unionLiterals.entries()].map(([unionName, members]) => [
      unionName,
      Object.fromEntries(members.entries()),
    ]),
  );
