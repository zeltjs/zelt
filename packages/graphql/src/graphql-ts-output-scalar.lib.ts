import type { AnyGqlScalar } from './gql-scalar.lib';
import { toGraphqlTypeName } from './graphql-name.lib';
import { readGraphqlScalarMarker } from './graphql-scalar-marker.lib';
import type { DeclaredGraphqlName, TsOutputReader } from './graphql-ts-name.lib';
import { readDeclaredGraphqlName } from './graphql-ts-name.lib';
import type { GraphqlTypeRef, GraphqlTypeRegistry } from './graphql-type-registry.lib';
import {
  buildEnumValues,
  claimGraphqlEnum,
  claimGraphqlScalar,
  warnGraphqlWidening,
} from './graphql-type-registry.lib';

type TSType = import('typescript').Type;
type TSTypeNode = import('typescript').TypeNode;

type OutputSite = { readonly nameHint: string; readonly path: string };
export type TsOutputContext = {
  readonly reader: TsOutputReader;
  readonly registry: GraphqlTypeRegistry;
  readonly registeredScalars: ReadonlyMap<string, AnyGqlScalar>;
  readonly scalarValueTypes: Map<string, readonly TSType[]>;
};

/** @throws {Error} */
export const assertFiniteNumberLiteral = (type: TSType, path: string): void => {
  if (type.isNumberLiteral() && !Number.isFinite(type.value)) {
    throw new Error(
      `Non-finite numeric literal '${type.value}' at ${path} cannot be represented in GraphQL SDL`,
    );
  }
};

const isPureStringBrand = (type: TSType, reader: TsOutputReader): boolean =>
  type.isIntersection() && type.types.some((t) => (t.flags & reader.ts.TypeFlags.String) !== 0);

const isPureNumberBrand = (type: TSType, reader: TsOutputReader): boolean =>
  type.isIntersection() && type.types.some((t) => (t.flags & reader.ts.TypeFlags.Number) !== 0);

const isFullBooleanType = (type: TSType, reader: TsOutputReader): boolean => {
  const { TypeFlags } = reader.ts;
  if ((type.flags & TypeFlags.Boolean) !== 0) return true;
  if (type.isIntersection() && type.types.some((t) => (t.flags & TypeFlags.Boolean) !== 0)) {
    return true;
  }
  if (!type.isUnion()) return false;
  const allBool = type.types.every((m) => (m.flags & TypeFlags.BooleanLike) !== 0);
  if (!allBool) return false;
  const spellings = new Set(type.types.map((m) => reader.checker.typeToString(m)));
  return spellings.has('true') && spellings.has('false');
};

const collectStringLiterals = (type: TSType): readonly string[] | undefined => {
  if (type.isStringLiteral()) return [type.value];
  if (!type.isUnion()) return undefined;
  const values: string[] = [];
  for (const member of type.types) {
    if (!member.isStringLiteral()) return undefined;
    values.push(member.value);
  }
  return values.length > 0 ? values : undefined;
};

const isAllStringLike = (type: TSType, ts: TsOutputReader['ts']): boolean => {
  const members = type.isUnion() ? type.types : [type];
  return members.length > 0 && members.every((m) => (m.flags & ts.TypeFlags.StringLike) !== 0);
};

const isAllNumberLike = (type: TSType, ts: TsOutputReader['ts']): boolean => {
  const members = type.isUnion() ? type.types : [type];
  return members.length > 0 && members.every((m) => (m.flags & ts.TypeFlags.NumberLike) !== 0);
};

const tryConvertBooleanScalar = (
  type: TSType,
  site: OutputSite,
  ctx: TsOutputContext,
): GraphqlTypeRef | undefined => {
  const { reader, registry } = ctx;
  if (isFullBooleanType(type, reader)) return { type: 'Boolean', nullable: false };
  if ((type.flags & reader.ts.TypeFlags.BooleanLiteral) !== 0 && !type.isUnion()) {
    const label = reader.checker.typeToString(type);
    warnGraphqlWidening(
      registry,
      `TypeScript boolean literal '${label}' at ${site.path} is widened to GraphQL Boolean in SDL`,
    );
    return { type: 'Boolean', nullable: false };
  }
  return undefined;
};

/** @throws {Error} */
const convertStringLiteralEnum = (
  literals: readonly string[],
  declared: DeclaredGraphqlName | undefined,
  site: OutputSite,
  registry: GraphqlTypeRegistry,
): GraphqlTypeRef => {
  const built = buildEnumValues(literals);
  if (built.kind === 'ok') {
    return claimGraphqlEnum(registry, declared ?? { name: site.nameHint, label: site.path }, built);
  }
  warnGraphqlWidening(
    registry,
    `TypeScript string literal type at ${site.path} cannot form a distinct GraphQL enum (${built.reason}); widened to GraphQL String`,
  );
  return { type: 'String', nullable: false };
};

/** @throws {Error} */
const tryConvertStringOrEnum = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAlias: DeclaredGraphqlName | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
): GraphqlTypeRef | undefined => {
  const { reader, registry } = ctx;
  const literals = collectStringLiterals(type);
  if (literals) {
    const declared = readDeclaredGraphqlName(type, typeNode, reader) ?? outerAlias;
    return convertStringLiteralEnum(literals, declared, site, registry);
  }
  if ((type.flags & reader.ts.TypeFlags.String) !== 0 || isPureStringBrand(type, reader)) {
    return { type: 'String', nullable: false };
  }
  if (isAllStringLike(type, reader.ts)) {
    const label = reader.checker.typeToString(type);
    warnGraphqlWidening(
      registry,
      `TypeScript string subtype '${label}' at ${site.path} is widened to GraphQL String in SDL`,
    );
    return { type: 'String', nullable: false };
  }
  return undefined;
};

/** @throws {Error} */
const tryConvertNumberScalar = (
  type: TSType,
  site: OutputSite,
  ctx: TsOutputContext,
): GraphqlTypeRef | undefined => {
  const { reader, registry } = ctx;
  if ((type.flags & reader.ts.TypeFlags.Number) !== 0 || isPureNumberBrand(type, reader)) {
    return { type: 'Float', nullable: false };
  }
  if (isAllNumberLike(type, reader.ts)) {
    for (const member of type.isUnion() ? type.types : [type]) {
      assertFiniteNumberLiteral(member, site.path);
    }
    const label = reader.checker.typeToString(type);
    warnGraphqlWidening(
      registry,
      `TypeScript numeric literal type '${label}' at ${site.path} is widened to GraphQL Float in SDL`,
    );
    return { type: 'Float', nullable: false };
  }
  return undefined;
};

/** @throws {Error} */
export const tryConvertScalarOrEnum = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAlias: DeclaredGraphqlName | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
): GraphqlTypeRef | undefined =>
  tryConvertBooleanScalar(type, site, ctx) ??
  tryConvertStringOrEnum(type, typeNode, outerAlias, site, ctx) ??
  tryConvertNumberScalar(type, site, ctx);

export const isPrimitiveBrand = (type: TSType, reader: TsOutputReader): boolean =>
  isPureStringBrand(type, reader) || isPureNumberBrand(type, reader);

/** @throws {Error} */
const assertRegisteredScalar = (name: string, path: string, ctx: TsOutputContext): string => {
  const graphqlName = toGraphqlTypeName(name);
  const registered = ctx.registeredScalars.get(graphqlName);
  if (!registered) {
    throw new Error(
      `GraphQL scalar ${graphqlName} at ${path} is not registered. Register it on the endpoint: graphql({ scalars: [...] }).`,
    );
  }
  if (registered.name !== name) {
    throw new Error(
      `GraphQL scalar ${name} at ${path} is not registered: the endpoint registers ${registered.name} (which also normalizes to ${graphqlName}). Register ${name} instead, or mark the value with ${registered.name}.`,
    );
  }
  return graphqlName;
};

/** @throws {Error} */
const recordScalarValueType = (
  graphqlName: string,
  value: TSType,
  path: string,
  ctx: TsOutputContext,
): void => {
  const previous = ctx.scalarValueTypes.get(graphqlName) ?? [];
  const { checker } = ctx.reader;
  const conflict = previous.find(
    (existing) =>
      !(checker.isTypeAssignableTo(existing, value) && checker.isTypeAssignableTo(value, existing)),
  );
  if (conflict) {
    throw new Error(
      `GraphQL scalar name conflict for ${graphqlName} at ${path}: value type '${checker.typeToString(value)}' is incompatible with '${checker.typeToString(conflict)}'.`,
    );
  }
  if (!previous.includes(value)) {
    ctx.scalarValueTypes.set(graphqlName, [...previous, value]);
  }
};

/** @throws {Error} */
export const readOutputScalarMarker = (type: TSType, path: string, reader: TsOutputReader) => {
  const marker = readGraphqlScalarMarker(type, reader);
  if (marker?.kind === 'broken') throw new Error(`${marker.problem} (at ${path})`);
  return marker;
};

/** @throws {Error} */
export const convertMarkedScalar = (
  type: TSType,
  site: OutputSite,
  ctx: TsOutputContext,
): GraphqlTypeRef | undefined => {
  const marker = readOutputScalarMarker(type, site.path, ctx.reader);
  if (!marker) return undefined;
  if (marker.kind === 'id') return { type: 'ID', nullable: false };
  const graphqlName = assertRegisteredScalar(marker.name, site.path, ctx);
  recordScalarValueType(graphqlName, marker.value, site.path, ctx);
  return claimGraphqlScalar(ctx.registry, graphqlName);
};
