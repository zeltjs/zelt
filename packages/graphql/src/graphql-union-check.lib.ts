import {
  isGraphqlScalarMarkerProperty,
  readGraphqlScalarMarker,
} from './graphql-scalar-marker.lib';
import type { UnionMemberLiterals } from './graphql-type-registry.lib';

type TS = typeof import('typescript');
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
type TSSymbol = import('typescript').Symbol;

export type UnionMemberAnalysis = {
  readonly label: string;
  readonly fields: readonly string[];
  readonly literals: UnionMemberLiterals;
  readonly possibleProperties: ReadonlyMap<string, TSType>;
};

const isInternalPropertyName = (name: string): boolean =>
  name.startsWith('__@') || isGraphqlScalarMarkerProperty(name);

export type UnionMemberKind = 'object' | 'scalar' | 'non-object';

const isPlainObjectType = (member: TSType, ts: TS): boolean => {
  if ((member.flags & ts.TypeFlags.Object) !== 0) return true;
  return (
    member.isIntersection() &&
    member.types.every((part) => (part.flags & ts.TypeFlags.Object) !== 0)
  );
};

/**
 * Classifies a non-nullish union member type and surfaces broken scalar markers cleanly.
 * @throws {Error}
 */
export const classifyUnionMember = (
  member: TSType,
  path: string,
  checker: TSTypeChecker,
  ts: TS,
): UnionMemberKind => {
  const marker = readGraphqlScalarMarker(member, { checker, ts });
  if (marker?.kind === 'broken') {
    throw new Error(`${marker.problem} (at ${path})`);
  }
  if (marker !== undefined) return 'scalar';
  if (checker.isArrayType(member) || checker.isTupleType(member)) return 'non-object';
  return isPlainObjectType(member, ts) ? 'object' : 'non-object';
};

const isPrototypeAccessor = (prop: TSSymbol, ts: TS): boolean => {
  const decls = prop.declarations ?? [];
  return (
    decls.length > 0 &&
    decls.every((d) => ts.isGetAccessorDeclaration(d) || ts.isSetAccessorDeclaration(d))
  );
};

const readSingleLiteralValue = (
  propType: TSType,
  checker: TSTypeChecker,
  ts: TS,
): readonly [string | number | boolean] | undefined => {
  if (propType.isStringLiteral()) return [propType.value];
  if (propType.isNumberLiteral()) return [propType.value];
  if ((propType.flags & ts.TypeFlags.BooleanLiteral) !== 0 && !propType.isUnion()) {
    const text = checker.typeToString(propType);
    if (text === 'true') return [true];
    if (text === 'false') return [false];
  }
  return undefined;
};

export const analyzeObjectUnionMember = (
  type: TSType,
  label: string,
  checker: TSTypeChecker,
  ts: TS,
): UnionMemberAnalysis => {
  const fields: string[] = [];
  const literalEntries: [string, string | number | boolean][] = [];
  const possibleProperties = new Map<string, TSType>();

  for (const prop of checker.getPropertiesOfType(type)) {
    const name = prop.getName();
    if (isInternalPropertyName(name)) continue;
    const propType = checker.getTypeOfSymbol(prop);
    possibleProperties.set(name, propType);
    const isOptional = (prop.flags & ts.SymbolFlags.Optional) !== 0;
    if (isOptional || isPrototypeAccessor(prop, ts)) continue;
    fields.push(name);
    const literal = readSingleLiteralValue(propType, checker, ts);
    if (literal) literalEntries.push([name, literal[0]]);
  }

  return {
    label,
    fields,
    literals: Object.fromEntries(literalEntries),
    possibleProperties,
  };
};

const matchesBooleanLiteral = (
  member: TSType,
  literal: boolean,
  checker: TSTypeChecker,
  ts: TS,
): boolean =>
  (member.flags & ts.TypeFlags.Boolean) !== 0 ||
  ((member.flags & ts.TypeFlags.BooleanLiteral) !== 0 &&
    checker.typeToString(member) === String(literal));

const matchesSingleLiteral = (
  member: TSType,
  literal: string | number | boolean,
  checker: TSTypeChecker,
  ts: TS,
): boolean => {
  if (typeof literal === 'string') {
    const stringFlags =
      ts.TypeFlags.String | ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping;
    return (
      (member.flags & stringFlags) !== 0 || (member.isStringLiteral() && member.value === literal)
    );
  }
  if (typeof literal === 'number') {
    return (
      (member.flags & ts.TypeFlags.Number) !== 0 ||
      (member.isNumberLiteral() && member.value === literal)
    );
  }
  return matchesBooleanLiteral(member, literal, checker, ts);
};

const acceptsLiteral = (
  propType: TSType,
  literal: string | number | boolean,
  checker: TSTypeChecker,
  ts: TS,
): boolean => {
  const members = propType.isUnion() ? propType.types : [propType];
  return members.some((member) => matchesSingleLiteral(member, literal, checker, ts));
};

const canValueMatchCandidate = (
  source: UnionMemberAnalysis,
  candidate: UnionMemberAnalysis,
  checker: TSTypeChecker,
  ts: TS,
): boolean => {
  for (const requiredField of candidate.fields) {
    if (!source.possibleProperties.has(requiredField)) return false;
  }
  for (const [key, literalValue] of Object.entries(candidate.literals)) {
    const sourceProp = source.possibleProperties.get(key);
    if (!sourceProp || !acceptsLiteral(sourceProp, literalValue, checker, ts)) return false;
  }
  return true;
};

/**
 * Ensures every runtime value of one union member satisfies only its own member predicate.
 * @throws {Error}
 */
export const assertUnionMembersDistinguishable = (
  unionName: string,
  members: readonly UnionMemberAnalysis[],
  checker: TSTypeChecker,
  ts: TS,
): void => {
  for (const source of members) {
    const conflict = members.find(
      (candidate) => candidate !== source && canValueMatchCandidate(source, candidate, checker, ts),
    );
    if (conflict) {
      throw new Error(
        `GraphQL union ${unionName} cannot distinguish ${source.label} from ${conflict.label} at runtime: a value of ${source.label} can satisfy every required field and literal of ${conflict.label}. Give each member a distinct discriminant literal or unique required property.`,
      );
    }
  }
};
