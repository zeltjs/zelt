import { isValidGraphqlFieldName } from './graphql-name.lib';
import { isGraphqlScalarMarkerProperty } from './graphql-scalar-marker.lib';
import type { TsOutputReader } from './graphql-ts-name.lib';

type TSType = import('typescript').Type;
type TSTypeNode = import('typescript').TypeNode;
type TSSymbol = import('typescript').Symbol;

export const hasDefinedPropertyValue = (type: TSType, ts: TsOutputReader['ts']): boolean =>
  (type.isUnion() ? type.types : [type]).some(
    (part) => (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Never)) === 0,
  );

export const isInternalPropertyName = (name: string): boolean =>
  name.startsWith('__@') || isGraphqlScalarMarkerProperty(name);

const readDeclaredPropertyTypeNode = (
  prop: TSSymbol,
  ts: TsOutputReader['ts'],
): TSTypeNode | undefined => {
  const decl = prop.valueDeclaration ?? prop.declarations?.[0];
  if (!decl) return undefined;
  return ts.isPropertySignature(decl) || ts.isPropertyDeclaration(decl) ? decl.type : undefined;
};

const hasNull = (type: TSType, ts: TsOutputReader['ts']): boolean =>
  (type.isUnion() ? type.types : [type]).some((part) => (part.flags & ts.TypeFlags.Null) !== 0);

export const matchingPropertyTypeNode = (
  prop: TSSymbol,
  propType: TSType,
  reader: TsOutputReader,
): TSTypeNode | undefined => {
  const node = readDeclaredPropertyTypeNode(prop, reader.ts);
  if (!node) return undefined;
  const { checker, ts } = reader;
  const nodeType = checker.getTypeFromTypeNode(node);
  if (nodeType === propType) return node;
  if ((prop.flags & ts.SymbolFlags.Optional) === 0) return undefined;
  const matches = checker.getNonNullableType(nodeType) === checker.getNonNullableType(propType);
  return matches && hasNull(nodeType, ts) === hasNull(propType, ts) ? node : undefined;
};

/** @throws {Error} */
export const validatePlainObjectShape = (
  type: TSType,
  path: string,
  reader: TsOutputReader,
): void => {
  if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0) {
    throw new Error(`Function or constructor type at ${path} cannot be represented in GraphQL SDL`);
  }
  if (reader.checker.getAwaitedType(type) !== type) {
    throw new Error(
      `Nested Promise type at ${path} cannot be represented as a GraphQL object field`,
    );
  }
  if (reader.checker.getIndexInfosOfType(type).length > 0) {
    throw new Error(
      `Dictionary / index-signature type '${reader.checker.typeToString(type)}' at ${path} cannot be represented as a GraphQL object type`,
    );
  }
};

export const isNonPublicProperty = (prop: TSSymbol, ts: TsOutputReader['ts']): boolean => {
  const name = prop.getName();
  if (name.startsWith('#') || name.startsWith('__#')) return true;
  const flags = ts.ModifierFlags.Private | ts.ModifierFlags.Protected;
  return (
    prop.declarations?.some((decl) => (ts.getCombinedModifierFlags(decl) & flags) !== 0) ?? false
  );
};

/** @throws {Error} */
const validateObjectProperty = (
  prop: TSSymbol,
  propType: TSType,
  objectLabel: string,
  path: string,
  { checker, ts }: TsOutputReader,
): void => {
  const name = prop.getName();
  if (isNonPublicProperty(prop, ts)) {
    throw new Error(
      `Object type '${objectLabel}' at ${path} has non-public property '${name}', which cannot be represented in GraphQL SDL`,
    );
  }
  if (
    (prop.flags & ts.SymbolFlags.Method) !== 0 ||
    checker.getNonNullableType(propType).getCallSignatures().length > 0
  ) {
    throw new Error(
      `Object type '${objectLabel}' at ${path} has method or function property '${name}', which cannot be represented in GraphQL SDL`,
    );
  }
  if (!isValidGraphqlFieldName(name)) {
    throw new Error(`Invalid GraphQL field name: ${objectLabel}.${name}`);
  }
};

/** @throws {Error} */
export const collectValidObjectProperties = (
  type: TSType,
  objectLabel: string,
  path: string,
  reader: TsOutputReader,
): readonly TSSymbol[] => {
  const props: TSSymbol[] = [];
  for (const prop of reader.checker.getPropertiesOfType(type)) {
    if (isInternalPropertyName(prop.getName())) continue;
    const propType = reader.checker.getTypeOfSymbol(prop);
    validateObjectProperty(prop, propType, objectLabel, path, reader);
    const optional = (prop.flags & reader.ts.SymbolFlags.Optional) !== 0;
    if (optional && !hasDefinedPropertyValue(propType, reader.ts)) continue;
    props.push(prop);
  }
  if (props.length === 0) {
    throw new Error(
      `Empty object type '${objectLabel}' at ${path} has no GraphQL fields and cannot be represented in SDL`,
    );
  }
  return props;
};
