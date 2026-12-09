import type { ModelTypeReader } from './graphql-model-checker.lib';
import { isLibSymbol, typeText, unwrapAliasSymbol } from './graphql-model-checker.lib';
import type { Read } from './graphql-model-read.lib';
import { absent, ok, rejected } from './graphql-model-read.lib';

type Type = import('typescript').Type;

/** `Pick<Model, keys>`: the model it selects from and the selected property names. */
export type PickRef = { readonly model: Type; readonly keys: readonly string[] };

// Every instance of lib `Pick` keeps the mapped type declared inside `Pick` as its symbol,
// whatever alias names it, so Pick-ness does not depend on how the reference is written.
const isPickInstance = (type: Type, reader: ModelTypeReader): boolean =>
  Boolean(
    type.getSymbol()?.declarations?.some((declaration) => {
      const { parent } = declaration;
      return (
        reader.ts.isTypeAliasDeclaration(parent) &&
        isLibSymbol(reader.checker.getSymbolAtLocation(parent.name), 'Pick', reader.program)
      );
    }),
  );

type TypeNode = import('typescript').TypeNode;
type Alias = import('typescript').TypeAliasDeclaration;
type Substitutions = ReadonlyMap<Type, Type>;

const substitutedType = (type: Type, substitutions: Substitutions): Type =>
  substitutions.get(type) ?? type;

const aliasDeclaration = (
  symbol: import('typescript').Symbol | undefined,
  reader: ModelTypeReader,
) => symbol?.declarations?.find(reader.ts.isTypeAliasDeclaration);

const bindAliasParameters = (
  alias: Alias,
  arguments_: readonly Type[],
  reader: ModelTypeReader,
): Substitutions => {
  const substitutions = new Map<Type, Type>();
  for (const [index, parameter] of (alias.typeParameters ?? []).entries()) {
    const fallback = parameter.default && reader.checker.getTypeFromTypeNode(parameter.default);
    const argument = arguments_[index] ?? fallback;
    if (argument) {
      substitutions.set(
        reader.checker.getTypeAtLocation(parameter),
        substitutedType(argument, substitutions),
      );
    }
  }
  return substitutions;
};

const indexedType = (object: Type, index: Type, { checker, ts }: ModelTypeReader) => {
  if ((index.flags & ts.TypeFlags.Number) !== 0) {
    return checker.getIndexTypeOfType(object, ts.IndexKind.Number);
  }
  if (!index.isStringLiteral() && !index.isNumberLiteral()) return undefined;
  const property = checker.getPropertyOfType(object, String(index.value));
  return property && checker.getTypeOfSymbol(property);
};

const resolveTypeArgument = (
  node: TypeNode,
  substitutions: Substitutions,
  reader: ModelTypeReader,
): Type => {
  const declared = substitutedType(reader.checker.getTypeFromTypeNode(node), substitutions);
  if (!reader.ts.isIndexedAccessTypeNode(node)) return declared;
  const object = resolveTypeArgument(node.objectType, substitutions, reader);
  const index = resolveTypeArgument(node.indexType, substitutions, reader);
  return indexedType(object, index, reader) ?? declared;
};

const findPickTarget = (
  node: TypeNode,
  substitutions: Substitutions,
  reader: ModelTypeReader,
): Type | undefined => {
  const { checker, ts } = reader;
  if (ts.isParenthesizedTypeNode(node)) return findPickTarget(node.type, substitutions, reader);
  if (!ts.isTypeReferenceNode(node)) return undefined;
  const reference = checker.getSymbolAtLocation(node.typeName);
  const symbol = reference && unwrapAliasSymbol(reference, reader);
  const arguments_ = (node.typeArguments ?? []).map((arg) =>
    resolveTypeArgument(arg, substitutions, reader),
  );
  if (isLibSymbol(symbol, 'Pick', reader.program)) return arguments_[0];
  const alias = aliasDeclaration(symbol, reader);
  return (
    alias && findPickTarget(alias.type, bindAliasParameters(alias, arguments_, reader), reader)
  );
};

const readAliasTarget = (type: Type, reader: ModelTypeReader): Type | undefined => {
  const args = type.aliasTypeArguments ?? [];
  if (isLibSymbol(type.aliasSymbol, 'Pick', reader.program)) return args[0];
  const alias = aliasDeclaration(type.aliasSymbol, reader);
  return alias && findPickTarget(alias.type, bindAliasParameters(alias, args, reader), reader);
};

const declaringModel = (type: Type, reader: ModelTypeReader): Type | undefined => {
  const owners = new Set(
    reader.checker
      .getPropertiesOfType(type)
      .map((property) => property.declarations?.[0]?.parent)
      .map((node) => (node ? reader.checker.getTypeAtLocation(node) : undefined)),
  );
  const [model, ...others] = owners;
  return others.length === 0 ? model : undefined;
};

export const readPick = (type: Type, reader: ModelTypeReader): Read<PickRef> => {
  if (!isPickInstance(type, reader)) return absent;
  const model = readAliasTarget(type, reader) ?? declaringModel(type, reader);
  if (!model) return rejected(`cannot tell which model ${typeText(type, reader)} picks from`);
  const keys = reader.checker.getPropertiesOfType(type).map((property) => property.name);
  return ok({ model, keys });
};

export const readModelIdPick = (type: Type, reader: ModelTypeReader): Read<Type> => {
  if (!isPickInstance(type, reader)) return absent;
  const keys = reader.checker.getPropertiesOfType(type).map((property) => property.name);
  if (keys.length !== 1 || keys[0] !== 'id') return absent;
  const pick = readPick(type, reader);
  return pick.kind === 'ok' ? ok(pick.value.model) : pick;
};
