import { resolveLegacyScalarRefFromNode } from './graphql-legacy-scalar.lib';
import type { GraphqlModelValue } from './graphql-model.types';
import type { ModelTypeReader } from './graphql-model-checker.lib';
import {
  arrayElement,
  MAX_GENERIC_EXPANSION_DEPTH,
  withoutNullish,
} from './graphql-model-checker.lib';
import { readModelIdPick } from './graphql-model-pick.lib';
import type { Result } from './graphql-model-read.lib';
import { ok, rejected } from './graphql-model-read.lib';
import { readShape } from './graphql-model-reference.lib';
import { isPublicValue, readModelValue } from './graphql-model-value.lib';
import { toPascalCase } from './graphql-name.lib';
import type { TsOutputContext } from './graphql-ts-output.lib';
import { convertTsOutputType } from './graphql-ts-output.lib';
import {
  isInternalPropertyName,
  isNonPublicProperty,
  matchingPropertyTypeNode,
} from './graphql-ts-output-property.lib';
import { recordGraphqlEnumField, renderGraphqlTypeRef } from './graphql-type-registry.lib';

type Type = import('typescript').Type;
type Symbol = import('typescript').Symbol;
type TypeNode = import('typescript').TypeNode;

const isIgnoredProperty = (prop: Symbol, ts: ModelTypeReader['ts']): boolean =>
  isInternalPropertyName(prop.getName()) ||
  isNonPublicProperty(prop, ts) ||
  (prop.flags & ts.SymbolFlags.Method) !== 0;

const isWalkableObject = (type: Type, reader: ModelTypeReader): boolean => {
  const isObject = (part: Type) => (part.flags & reader.ts.TypeFlags.Object) !== 0;
  const parts = type.isIntersection() ? type.types : [type];
  if (!parts.every(isObject)) return false;
  if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0) return false;
  return reader.checker.getAwaitedType(type) === type;
};

const outputChildren = (type: Type, reader: ModelTypeReader): readonly Type[] => {
  if (type.isUnion()) return type.types;
  if (reader.checker.isArrayType(type) || reader.checker.isTupleType(type)) {
    const element = reader.checker.getIndexTypeOfType(type, reader.ts.IndexKind.Number);
    return element ? [element] : [];
  }
  if (!isWalkableObject(type, reader)) return [];
  return reader.checker
    .getPropertiesOfType(type)
    .filter((prop) => !isIgnoredProperty(prop, reader.ts))
    .map((prop) => reader.checker.getTypeOfSymbol(prop));
};

const walkModelReferences = (
  type: Type,
  reader: ModelTypeReader,
  visited: Set<Type>,
  found: Type[],
  depth: number,
): Result<null> => {
  if (visited.has(type)) return ok(null);
  if (depth > MAX_GENERIC_EXPANSION_DEPTH) return rejected('type expands without bound');
  visited.add(type);

  const pick = readModelIdPick(type, reader);
  if (pick.kind === 'rejected') return pick;
  if (pick.kind === 'ok') {
    found.push(pick.value);
    return ok(null);
  }
  for (const child of outputChildren(type, reader)) {
    const result = walkModelReferences(child, reader, visited, found, depth + 1);
    if (result.kind === 'rejected') return result;
  }
  return ok(null);
};

/** Walks an output type graph and returns every single-key `Pick<Model, 'id'>` model type. */
export const collectModelReferencesInType = (
  root: Type,
  reader: ModelTypeReader,
): Result<readonly Type[]> => {
  const found: Type[] = [];
  const res = walkModelReferences(root, reader, new Set(), found, 0);
  return res.kind === 'rejected' ? res : ok(found);
};

const referencesRawModel = (
  type: Type,
  models: ReadonlySet<Type>,
  reader: ModelTypeReader,
  visited: Set<Type>,
  depth: number,
): boolean => {
  if (visited.has(type) || depth > MAX_GENERIC_EXPANSION_DEPTH) return false;
  visited.add(type);
  if (readModelIdPick(type, reader).kind === 'ok') return false;
  if (models.has(type)) return true;
  return outputChildren(type, reader).some((child) =>
    referencesRawModel(child, models, reader, visited, depth + 1),
  );
};

/** True when a model property references another model directly rather than a value object. */
export const isModelRelationType = (
  propType: Type,
  models: ReadonlySet<Type>,
  reader: ModelTypeReader,
): boolean => {
  const target = readShape(propType, reader).target;
  if (readModelIdPick(target, reader).kind === 'ok') return false;
  return models.has(target) || referencesRawModel(target, models, reader, new Set(), 0);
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
    },
    outputCtx,
  );
  const rendered = renderGraphqlTypeRef({ ...ref, nullable: ref.nullable || optional });
  recordGraphqlEnumField(outputCtx.registry, modelName, propName, ref.enumMapping);
  return { kind: 'output', sdlType: rendered };
};
