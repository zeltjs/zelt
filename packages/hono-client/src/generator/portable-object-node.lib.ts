import {
  buildCallSignatureDeclaration,
  buildFunctionTypeNode,
} from './portable-signature-node.lib';

type TypeScriptModule = typeof import('typescript');
type TSNode = import('typescript').Node;
type TSSymbol = import('typescript').Symbol;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
type TSTypeElement = import('typescript').TypeElement;
type TSTypeNode = import('typescript').TypeNode;

export type ObjectNodeResult<T> =
  | { ok: true; readonly value: T }
  | { ok: false; readonly message: string };

export type ObjectNodeContext = {
  readonly checker: TSTypeChecker;
  readonly anchorNode: TSNode;
  readonly ts: TypeScriptModule;
  readonly buildTypeNode: (
    type: TSType,
    extraTypeParams?: readonly string[],
  ) => ObjectNodeResult<TSTypeNode>;
};

const VALID_IDENTIFIER_PATTERN = /^[A-Za-z_$][\w$]*$/;

const isSymbolProperty = (prop: TSSymbol): boolean => String(prop.escapedName).startsWith('__@');

const hasFlag = (flags: number, mask: number): boolean => (flags & mask) !== 0;

const propertyNameText = (
  name: import('typescript').PropertyName,
  ts: TypeScriptModule,
): string | undefined =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)
    ? name.text
    : undefined;

const recordPropertyReadonly = (
  member: TSTypeElement,
  ts: TypeScriptModule,
  map: Map<string, boolean>,
): void => {
  if (!ts.isPropertySignature(member)) return;
  const key = propertyNameText(member.name, ts);
  if (!key) return;
  const isReadonly =
    member.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ReadonlyKeyword) ?? false;
  map.set(key, isReadonly);
};

// Use TypeScript's resolved TypeLiteralNode so mapped types adding/removing readonly are accurate.
const buildResolvedReadonlyMap = (
  type: TSType,
  context: ObjectNodeContext,
): ReadonlyMap<string, boolean> => {
  const map = new Map<string, boolean>();
  const { checker, anchorNode, ts } = context;
  const typeNode = checker.typeToTypeNode(
    type,
    anchorNode,
    ts.NodeBuilderFlags.NoTruncation | ts.NodeBuilderFlags.InTypeAlias,
  );
  if (!typeNode || !ts.isTypeLiteralNode(typeNode)) return map;

  for (const member of typeNode.members) {
    recordPropertyReadonly(member, ts, map);
  }
  return map;
};

const hasReadonlyKeyword = (
  declarations: readonly import('typescript').Declaration[],
  ts: TypeScriptModule,
): boolean =>
  declarations.some(
    (decl) =>
      ts.canHaveModifiers(decl) &&
      ts.getModifiers(decl)?.some((mod) => mod.kind === ts.SyntaxKind.ReadonlyKeyword),
  );

const hasReadonlyModifier = (prop: TSSymbol, ts: TypeScriptModule): boolean => {
  const declarations = prop.declarations;
  if (!declarations || declarations.length === 0) return false;
  if (hasReadonlyKeyword(declarations, ts)) return true;
  const hasGetter = declarations.some((decl) => ts.isGetAccessorDeclaration(decl));
  const hasSetter = declarations.some((decl) => ts.isSetAccessorDeclaration(decl));
  return hasGetter && !hasSetter;
};

// Omit redundant `readonly` on single-literal properties (e.g. `code: 'VALIDATION_FAILED'`) to keep generated types lint-clean.
const isSingleLiteralPropertyType = (type: TSType, ts: TypeScriptModule): boolean => {
  const f = ts.TypeFlags;
  return hasFlag(
    type.flags,
    f.BooleanLiteral | f.StringLiteral | f.NumberLiteral | f.BigIntLiteral | f.Null | f.Undefined,
  );
};

const shouldMarkPropertyReadonly = (
  prop: TSSymbol,
  propType: TSType,
  readonlyMap: ReadonlyMap<string, boolean>,
  ts: TypeScriptModule,
): boolean => {
  if (isSingleLiteralPropertyType(propType, ts)) return false;
  return readonlyMap.get(prop.name) ?? hasReadonlyModifier(prop, ts);
};

const createPropertyNameNode = (
  name: string,
  ts: TypeScriptModule,
): import('typescript').PropertyName =>
  VALID_IDENTIFIER_PATTERN.test(name)
    ? ts.factory.createIdentifier(name)
    : ts.factory.createStringLiteral(name);

const buildPropertySignature = (
  prop: TSSymbol,
  readonlyMap: ReadonlyMap<string, boolean>,
  context: ObjectNodeContext,
): ObjectNodeResult<TSTypeElement> => {
  const { checker, anchorNode, ts } = context;
  const propType = checker.getTypeOfSymbolAtLocation(prop, anchorNode);
  const builtType = context.buildTypeNode(propType);
  if (!builtType.ok) return builtType;

  const isReadonly = shouldMarkPropertyReadonly(prop, propType, readonlyMap, ts);
  const modifiers = isReadonly
    ? [ts.factory.createModifier(ts.SyntaxKind.ReadonlyKeyword)]
    : undefined;
  const questionToken = hasFlag(prop.flags, ts.SymbolFlags.Optional)
    ? ts.factory.createToken(ts.SyntaxKind.QuestionToken)
    : undefined;

  return {
    ok: true,
    value: ts.factory.createPropertySignature(
      modifiers,
      createPropertyNameNode(prop.name, ts),
      questionToken,
      builtType.value,
    ),
  };
};

const buildObjectPropertyMembers = (
  type: TSType,
  context: ObjectNodeContext,
): ObjectNodeResult<TSTypeElement[]> => {
  const readonlyMap = buildResolvedReadonlyMap(type, context);
  const members: TSTypeElement[] = [];
  for (const prop of context.checker.getPropertiesOfType(type)) {
    if (isSymbolProperty(prop)) continue;
    const built = buildPropertySignature(prop, readonlyMap, context);
    if (!built.ok) return built;
    members.push(built.value);
  }
  return { ok: true, value: members };
};

const buildIndexSignatureMembers = (
  type: TSType,
  context: ObjectNodeContext,
): ObjectNodeResult<TSTypeElement[]> => {
  const { checker, ts } = context;
  const members: TSTypeElement[] = [];
  for (const info of checker.getIndexInfosOfType(type)) {
    if (hasFlag(info.keyType.flags, ts.TypeFlags.ESSymbolLike)) continue;
    const keyNode = context.buildTypeNode(info.keyType);
    if (!keyNode.ok) return keyNode;
    const valueNode = context.buildTypeNode(info.type);
    if (!valueNode.ok) return valueNode;

    const modifiers = info.isReadonly
      ? [ts.factory.createModifier(ts.SyntaxKind.ReadonlyKeyword)]
      : undefined;
    const param = ts.factory.createParameterDeclaration(
      undefined,
      undefined,
      ts.factory.createIdentifier('key'),
      undefined,
      keyNode.value,
    );
    members.push(ts.factory.createIndexSignature(modifiers, [param], valueNode.value));
  }
  return { ok: true, value: members };
};

const isEmptyNeverRecord = (type: TSType, ts: TypeScriptModule): boolean => {
  if (type.aliasSymbol?.name !== 'Record') return false;
  const args = type.aliasTypeArguments;
  if (args?.length !== 2) return false;
  return args.every((arg) => hasFlag(arg.flags, ts.TypeFlags.Never));
};

const buildCallSignatureMembers = (
  calls: readonly import('typescript').Signature[],
  context: ObjectNodeContext,
): ObjectNodeResult<TSTypeElement[]> => {
  const members: TSTypeElement[] = [];
  for (const sig of calls) {
    const built = buildCallSignatureDeclaration(sig, context);
    if (!built.ok) return built;
    members.push(built.value);
  }
  return { ok: true, value: members };
};

const buildEmptyObjectNode = (
  type: TSType,
  context: ObjectNodeContext,
): ObjectNodeResult<TSTypeNode> => {
  const { ts } = context;
  if (isEmptyNeverRecord(type, ts)) {
    return {
      ok: true,
      value: ts.factory.createTypeReferenceNode('Record', [
        ts.factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
        ts.factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
      ]),
    };
  }
  return { ok: true, value: ts.factory.createTypeLiteralNode([]) };
};

const buildNonCallMembers = (
  type: TSType,
  context: ObjectNodeContext,
): ObjectNodeResult<TSTypeElement[]> => {
  const props = buildObjectPropertyMembers(type, context);
  if (!props.ok) return props;
  const indexes = buildIndexSignatureMembers(type, context);
  if (!indexes.ok) return indexes;
  return { ok: true, value: [...indexes.value, ...props.value] };
};

const buildCallOnlyOrEmptyNode = (
  type: TSType,
  calls: readonly import('typescript').Signature[],
  context: ObjectNodeContext,
): ObjectNodeResult<TSTypeNode> | undefined => {
  if (calls.length === 1 && calls[0]) return buildFunctionTypeNode(calls[0], context);
  if (calls.length === 0) return buildEmptyObjectNode(type, context);
  return undefined;
};

export const buildObjectTypeNode = (
  type: TSType,
  context: ObjectNodeContext,
): ObjectNodeResult<TSTypeNode> => {
  const nonCall = buildNonCallMembers(type, context);
  if (!nonCall.ok) return nonCall;
  const calls = type.getCallSignatures();

  if (nonCall.value.length === 0) {
    const shortcut = buildCallOnlyOrEmptyNode(type, calls, context);
    if (shortcut) return shortcut;
  }

  const callMembers = buildCallSignatureMembers(calls, context);
  if (!callMembers.ok) return callMembers;
  return {
    ok: true,
    value: context.ts.factory.createTypeLiteralNode([...callMembers.value, ...nonCall.value]),
  };
};
