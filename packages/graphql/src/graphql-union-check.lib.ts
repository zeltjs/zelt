import { readTypeScriptLiteral } from './graphql-ts-literal.lib';
import type { TsOutputReader } from './graphql-ts-name.lib';
import { hasDefinedPropertyValue, isInternalPropertyName } from './graphql-ts-output-property.lib';
import { assertFiniteNumberLiteral } from './graphql-ts-output-scalar.lib';
import type { UnionLiteral } from './graphql-type-registry.lib';

type TSType = import('typescript').Type;
type TSSymbol = import('typescript').Symbol;

type Discriminant = { readonly value: UnionLiteral; readonly type: TSType };

type UnionMemberAnalysis = {
  readonly label: string;
  readonly fields: readonly string[];
  readonly discriminants: ReadonlyMap<string, readonly Discriminant[]>;
  readonly possibleProperties: ReadonlyMap<string, TSType>;
};

const isPrototypeAccessor = (prop: TSSymbol, ts: TsOutputReader['ts']): boolean =>
  prop.declarations?.some(
    (decl) =>
      ts.isGetAccessorDeclaration(decl) ||
      ts.isSetAccessorDeclaration(decl) ||
      ts.isAutoAccessorPropertyDeclaration(decl),
  ) ?? false;

const runtimeDiscriminantType = (type: TSType, { ts }: TsOutputReader): TSType => {
  if (!type.isIntersection()) return type;
  const { StringLike, NumberLike, BooleanLike } = ts.TypeFlags;
  // Brands constrain TypeScript assignment without changing primitive values at runtime.
  return (
    type.types.find((part) => Boolean(part.flags & (StringLike | NumberLike | BooleanLike))) ?? type
  );
};

const readLiteralValue = (type: TSType, reader: TsOutputReader): UnionLiteral | undefined => {
  if (type.isStringLiteral() || type.isNumberLiteral()) return type.value;
  if ((type.flags & reader.ts.TypeFlags.Null) !== 0) return null;
  if ((type.flags & reader.ts.TypeFlags.BooleanLiteral) !== 0) {
    return reader.checker.typeToString(type) === 'true';
  }
  return undefined;
};

/** @throws {Error} */
const readDiscriminants = (
  prop: TSType,
  path: string,
  reader: TsOutputReader,
): readonly Discriminant[] | undefined => {
  const entries: Discriminant[] = [];
  for (const part of prop.isUnion() ? prop.types : [prop]) {
    const type = runtimeDiscriminantType(part, reader);
    assertFiniteNumberLiteral(type, path);
    const value = readLiteralValue(type, reader);
    if (value === undefined) return undefined;
    entries.push({ value, type });
  }
  if (entries.length === 2 && entries.every(({ value }) => typeof value === 'boolean')) {
    return undefined;
  }
  return entries;
};

const canBeUndefined = (type: TSType, ts: TsOutputReader['ts']): boolean =>
  (type.isUnion() ? type.types : [type]).some(
    (part) => (part.flags & ts.TypeFlags.Undefined) !== 0,
  );

const requiresOwnValue = (prop: TSSymbol, type: TSType, ts: TsOutputReader['ts']): boolean =>
  (prop.flags & ts.SymbolFlags.Optional) === 0 &&
  !canBeUndefined(type, ts) &&
  !isPrototypeAccessor(prop, ts);

/** @throws {Error} */
export const analyzeObjectUnionMember = (
  type: TSType,
  label: string,
  path: string,
  reader: TsOutputReader,
): UnionMemberAnalysis => {
  const fields: string[] = [];
  const discriminants = new Map<string, readonly Discriminant[]>();
  const possibleProperties = new Map<string, TSType>();

  for (const prop of reader.checker.getPropertiesOfType(type)) {
    const name = prop.getName();
    if (isInternalPropertyName(name)) continue;
    const propType = reader.checker.getTypeOfSymbol(prop);
    possibleProperties.set(name, propType);
    if (!requiresOwnValue(prop, propType, reader.ts)) continue;
    fields.push(name);
    const entries = readDiscriminants(propType, `${path}.${name}`, reader);
    if (entries) discriminants.set(name, entries);
  }

  return { label, fields, discriminants, possibleProperties };
};

const sourceAdmitsDiscriminant = (
  sourceProp: TSType,
  entry: Discriminant,
  reader: TsOutputReader,
): boolean => {
  const { checker } = reader;
  const { value, type } = entry;
  const isEnum = Boolean(type.flags & reader.ts.TypeFlags.EnumLiteral);
  const plainType =
    isEnum && (typeof value === 'string' || typeof value === 'number')
      ? readTypeScriptLiteral(value, reader)
      : type;
  const parts = sourceProp.isUnion() ? sourceProp.types : [sourceProp];
  return parts.some((part) => {
    const sourceType = runtimeDiscriminantType(part, reader);
    return (
      readLiteralValue(sourceType, reader) === value ||
      checker.isTypeAssignableTo(type, sourceType) ||
      checker.isTypeAssignableTo(plainType, sourceType)
    );
  });
};

const canValueMatchCandidate = (
  source: UnionMemberAnalysis,
  candidate: UnionMemberAnalysis,
  reader: TsOutputReader,
): boolean =>
  candidate.fields.every((field) => {
    const sourceProp = source.possibleProperties.get(field);
    if (!sourceProp) return true;
    if (!hasDefinedPropertyValue(sourceProp, reader.ts)) return false;
    const entries = candidate.discriminants.get(field);
    return !entries || entries.some((entry) => sourceAdmitsDiscriminant(sourceProp, entry, reader));
  });

/** @throws {Error} */
export const assertUnionMembersDistinguishable = (
  unionName: string,
  members: readonly UnionMemberAnalysis[],
  reader: TsOutputReader,
): void => {
  for (const source of members) {
    const conflict = members.find(
      (candidate) => candidate !== source && canValueMatchCandidate(source, candidate, reader),
    );
    if (conflict) {
      throw new Error(
        `GraphQL union ${unionName} cannot distinguish ${source.label} from ${conflict.label} at runtime: a value of ${source.label} can satisfy every required field and literal of ${conflict.label}. Use disjoint required literal values or exclude the opposing member's required field with ?: never.`,
      );
    }
  }
};
