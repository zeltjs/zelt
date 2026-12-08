import { resolveLegacyScalarRefFromNode } from './graphql-legacy-scalar.lib';
import type { GraphqlModelValue } from './graphql-model.types';
import type { ModelTypeReader } from './graphql-model-checker.lib';
import { arrayElement, withoutNullish } from './graphql-model-checker.lib';
import { readModelIdPick } from './graphql-model-pick.lib';
import type { Result } from './graphql-model-read.lib';
import { ok } from './graphql-model-read.lib';
import { readShape } from './graphql-model-reference.lib';
import { isPublicValue, readModelValue } from './graphql-model-value.lib';
import { toPascalCase } from './graphql-name.lib';
import type { TsOutputContext } from './graphql-ts-output.lib';
import { convertTsOutputType, matchingPropertyTypeNode } from './graphql-ts-output.lib';
import { recordGraphqlEnumField, renderGraphqlTypeRef } from './graphql-type-registry.lib';

type Type = import('typescript').Type;
type Symbol = import('typescript').Symbol;
type TypeNode = import('typescript').TypeNode;

const isIgnoredProperty = (prop: Symbol, ts: ModelTypeReader['ts']): boolean => {
  const name = prop.getName();
  if (name.startsWith('__@') || name === '__zeltGraphqlScalar') return true;
  if (name.startsWith('#') || name.startsWith('__#')) return true;
  return (prop.flags & ts.SymbolFlags.Method) !== 0;
};

const isWalkableObject = (type: Type, reader: ModelTypeReader): boolean => {
  if ((type.flags & reader.ts.TypeFlags.Object) === 0) return false;
  if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0) return false;
  return reader.checker.getAwaitedType(type) === type;
};

const walkModelReferences = (
  type: Type,
  reader: ModelTypeReader,
  visited: Set<Type>,
  found: Type[],
): Result<null> => {
  if (visited.has(type)) return ok(null);
  visited.add(type);

  const pick = readModelIdPick(type, reader);
  if (pick.kind === 'rejected') return pick;
  if (pick.kind === 'ok') {
    found.push(pick.value);
    return ok(null);
  }
  return walkCompositeModelReferences(type, reader, visited, found);
};

const walkTypeMembers = (
  members: readonly Type[],
  reader: ModelTypeReader,
  visited: Set<Type>,
  found: Type[],
): Result<null> => {
  for (const member of members) {
    const res = walkModelReferences(member, reader, visited, found);
    if (res.kind === 'rejected') return res;
  }
  return ok(null);
};

const walkCompositeModelReferences = (
  type: Type,
  reader: ModelTypeReader,
  visited: Set<Type>,
  found: Type[],
): Result<null> => {
  if (type.isUnion() || type.isIntersection()) {
    return walkTypeMembers(type.types, reader, visited, found);
  }
  if (reader.checker.isArrayType(type) || reader.checker.isTupleType(type)) {
    const elem = reader.checker.getIndexTypeOfType(type, reader.ts.IndexKind.Number);
    return elem ? walkModelReferences(elem, reader, visited, found) : ok(null);
  }
  return walkObjectModelReferences(type, reader, visited, found);
};

const walkObjectModelReferences = (
  type: Type,
  reader: ModelTypeReader,
  visited: Set<Type>,
  found: Type[],
): Result<null> => {
  if (!isWalkableObject(type, reader)) return ok(null);
  for (const prop of reader.checker.getPropertiesOfType(type)) {
    if (isIgnoredProperty(prop, reader.ts)) continue;
    const res = walkModelReferences(reader.checker.getTypeOfSymbol(prop), reader, visited, found);
    if (res.kind === 'rejected') return res;
  }
  return ok(null);
};

/** Walks an output type graph and returns every single-key `Pick<Model, 'id'>` model type. */
export const collectModelReferencesInType = (
  root: Type,
  reader: ModelTypeReader,
): Result<readonly Type[]> => {
  const found: Type[] = [];
  const res = walkModelReferences(root, reader, new Set(), found);
  return res.kind === 'rejected' ? res : ok(found);
};

const referencesRawModelComposite = (
  type: Type,
  models: ReadonlySet<Type>,
  reader: ModelTypeReader,
  visited: Set<Type>,
): boolean => {
  if (type.isUnion() || type.isIntersection()) {
    return type.types.some((member) => referencesRawModel(member, models, reader, visited));
  }
  if (reader.checker.isArrayType(type) || reader.checker.isTupleType(type)) {
    const elem = reader.checker.getIndexTypeOfType(type, reader.ts.IndexKind.Number);
    return elem ? referencesRawModel(elem, models, reader, visited) : false;
  }
  if (!isWalkableObject(type, reader)) return false;
  return reader.checker
    .getPropertiesOfType(type)
    .some(
      (prop) =>
        !isIgnoredProperty(prop, reader.ts) &&
        referencesRawModel(reader.checker.getTypeOfSymbol(prop), models, reader, visited),
    );
};

const referencesRawModel = (
  type: Type,
  models: ReadonlySet<Type>,
  reader: ModelTypeReader,
  visited: Set<Type>,
): boolean => {
  if (visited.has(type)) return false;
  visited.add(type);
  if (readModelIdPick(type, reader).kind === 'ok') return false;
  if (models.has(type)) return true;
  return referencesRawModelComposite(type, models, reader, visited);
};

/** True when a model property references another model directly rather than a value object. */
export const isModelRelationType = (
  propType: Type,
  models: ReadonlySet<Type>,
  reader: ModelTypeReader,
): boolean => {
  const target = readShape(propType, reader).target;
  if (readModelIdPick(target, reader).kind === 'ok') return false;
  return models.has(target) || referencesRawModel(target, models, reader, new Set());
};

const hasLegacyScalarRefNode = (
  node: import('typescript').TypeReferenceNode,
  reader: ModelTypeReader,
): boolean =>
  resolveLegacyScalarRefFromNode(node, reader.checker, reader.ts) !== undefined ||
  (node.typeArguments ?? []).some((arg) => hasLegacyScalarNode(arg, reader));

const hasLegacyScalarNode = (node: TypeNode | undefined, reader: ModelTypeReader): boolean => {
  if (!node) return false;
  const { ts } = reader;
  if (ts.isParenthesizedTypeNode(node) || ts.isTypeOperatorNode(node)) {
    return hasLegacyScalarNode(node.type, reader);
  }
  if (ts.isArrayTypeNode(node)) return hasLegacyScalarNode(node.elementType, reader);
  if (ts.isUnionTypeNode(node)) return node.types.some((t) => hasLegacyScalarNode(t, reader));
  return ts.isTypeReferenceNode(node) && hasLegacyScalarRefNode(node, reader);
};

const isFullBoolean = (type: Type, reader: ModelTypeReader): boolean => {
  const { TypeFlags } = reader.ts;
  if ((type.flags & TypeFlags.Boolean) !== 0) return true;
  if (!type.isUnion()) return false;
  if (!type.types.every((m) => (m.flags & TypeFlags.BooleanLike) !== 0)) return false;
  const spellings = new Set(type.types.map((m) => reader.checker.typeToString(m)));
  return spellings.has('true') && spellings.has('false');
};

const containsNonPlainScalar = (type: Type, reader: ModelTypeReader): boolean => {
  const inner = withoutNullish(type, reader).type;
  const elem = arrayElement(inner, reader);
  if (elem) return containsNonPlainScalar(elem, reader);
  if (isFullBoolean(inner, reader) || inner.isIntersection()) return false;
  if (inner.isUnion()) return inner.types.some((m) => containsNonPlainScalar(m, reader));
  const { TypeFlags } = reader.ts;
  const specialFlags =
    TypeFlags.StringLiteral |
    TypeFlags.TemplateLiteral |
    TypeFlags.StringMapping |
    TypeFlags.NumberLiteral |
    TypeFlags.BooleanLiteral;
  return (inner.flags & specialFlags) !== 0;
};

/**
 * Resolves a public model property type, keeping plain scalar shapes compatible with
 * the model runtime and delegating enums, custom scalars, value objects and unions
 * to `convertTsOutputType`.
 * @throws {Error} from graphql-ts-output.lib.ts:convertTsOutputType
 */
export const resolvePublicModelValue = async (
  modelName: string,
  propName: string,
  symbol: Symbol,
  propType: Type,
  optional: boolean,
  reader: ModelTypeReader,
  outputCtx: TsOutputContext,
): Promise<GraphqlModelValue> => {
  const propNode = matchingPropertyTypeNode(symbol, propType, outputCtx.reader);
  if (!hasLegacyScalarNode(propNode, reader) && !containsNonPlainScalar(propType, reader)) {
    const basic = readModelValue(propType, reader);
    if (isPublicValue(basic)) return basic;
  }
  const ref = await convertTsOutputType(
    propType,
    propNode,
    {
      nameHint: `${modelName}${toPascalCase(propName)}`,
      path: `${modelName}.${propName}`,
      isProperty: true,
    },
    outputCtx,
  );
  const rendered = renderGraphqlTypeRef({ ...ref, nullable: ref.nullable || optional });
  recordGraphqlEnumField(outputCtx.registry, modelName, propName, ref.enumMapping);
  return { kind: 'output', sdlType: rendered };
};
