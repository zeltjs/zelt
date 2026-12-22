import type { RewriteResult, SignatureRewriteContext } from './portable-signature-rewrite.lib';
import {
  rewriteCallSignature,
  rewriteConstructorType,
  rewriteConstructSignature,
  rewriteFunctionType,
  rewriteIndexSignature,
} from './portable-signature-rewrite.lib';

type TypeScriptModule = typeof import('typescript');
type TSNode = import('typescript').Node;
type TSProgram = import('typescript').Program;
type TSSignature = import('typescript').Signature;
type TSSymbol = import('typescript').Symbol;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
type TSTypeElement = import('typescript').TypeElement;
type TSTypeNode = import('typescript').TypeNode;

export type ObjectExpandContext = {
  readonly checker: TSTypeChecker;
  readonly program: TSProgram;
  readonly anchorNode: TSNode;
  readonly ts: TypeScriptModule;
  readonly expandType: (
    type: TSType,
    extraTypeParams?: readonly string[],
  ) => RewriteResult<TSTypeNode>;
};

const VALID_IDENTIFIER_PATTERN = /^[A-Za-z_$][\w$]*$/;

const hasFlag = (flags: number, mask: number): boolean => (flags & mask) !== 0;

const isSymbolProperty = (prop: TSSymbol): boolean => String(prop.escapedName).startsWith('__@');

const propertyNameText = (
  name: import('typescript').PropertyName,
  ts: TypeScriptModule,
): string | undefined =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)
    ? name.text
    : undefined;

const recordReadonlyMember = (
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

const buildResolvedReadonlyMap = (
  type: TSType,
  context: ObjectExpandContext,
): ReadonlyMap<string, boolean> => {
  const map = new Map<string, boolean>();
  const { checker, anchorNode, ts } = context;
  const node = checker.typeToTypeNode(
    type,
    anchorNode,
    ts.NodeBuilderFlags.NoTruncation | ts.NodeBuilderFlags.InTypeAlias,
  );
  if (!node || !ts.isTypeLiteralNode(node)) return map;

  for (const member of node.members) {
    recordReadonlyMember(member, ts, map);
  }
  return map;
};

const isSingleLiteralPropertyType = (type: TSType, ts: TypeScriptModule): boolean => {
  const f = ts.TypeFlags;
  return hasFlag(
    type.flags,
    f.BooleanLiteral | f.StringLiteral | f.NumberLiteral | f.BigIntLiteral | f.Null | f.Undefined,
  );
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

const hasDeclaredReadonly = (prop: TSSymbol, ts: TypeScriptModule): boolean => {
  const declarations = prop.declarations;
  if (!declarations || declarations.length === 0) return false;
  if (hasReadonlyKeyword(declarations, ts)) return true;
  const hasGetter = declarations.some((decl) => ts.isGetAccessorDeclaration(decl));
  const hasSetter = declarations.some((decl) => ts.isSetAccessorDeclaration(decl));
  return hasGetter && !hasSetter;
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
  context: ObjectExpandContext,
): RewriteResult<TSTypeElement> => {
  const { checker, anchorNode, ts } = context;
  const propType = checker.getTypeOfSymbolAtLocation(prop, anchorNode);
  const built = context.expandType(propType);
  if (!built.ok) return built;

  // Omit redundant `readonly` on single-literal properties to keep generated types lint-clean.
  const isReadonly =
    !isSingleLiteralPropertyType(propType, ts) &&
    (readonlyMap.get(prop.name) ?? hasDeclaredReadonly(prop, ts));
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
      built.value,
    ),
  };
};

const buildPropertyMembers = (
  type: TSType,
  context: ObjectExpandContext,
): RewriteResult<TSTypeElement[]> => {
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

const buildIndexMembers = (
  type: TSType,
  sigContext: SignatureRewriteContext,
): RewriteResult<TSTypeElement[]> => {
  const { checker, ts } = sigContext;
  const members: TSTypeElement[] = [];
  for (const info of checker.getIndexInfosOfType(type)) {
    if (hasFlag(info.keyType.flags, ts.TypeFlags.ESSymbolLike)) continue;
    const built = rewriteIndexSignature(info, sigContext);
    if (!built.ok) return built;
    members.push(built.value);
  }
  return { ok: true, value: members };
};

const buildSignatureMembers = (
  calls: readonly TSSignature[],
  constructs: readonly TSSignature[],
  sigContext: SignatureRewriteContext,
): RewriteResult<TSTypeElement[]> => {
  const members: TSTypeElement[] = [];
  for (const sig of calls) {
    const built = rewriteCallSignature(sig, sigContext);
    if (!built.ok) return built;
    members.push(built.value);
  }
  for (const sig of constructs) {
    const built = rewriteConstructSignature(sig, sigContext);
    if (!built.ok) return built;
    members.push(built.value);
  }
  return { ok: true, value: members };
};

const isEmptyNeverRecord = (type: TSType, ts: TypeScriptModule): boolean =>
  type.aliasSymbol?.name === 'Record' &&
  type.aliasTypeArguments?.length === 2 &&
  type.aliasTypeArguments.every((arg) => hasFlag(arg.flags, ts.TypeFlags.Never));

const buildEmptyObjectNode = (type: TSType, ts: TypeScriptModule): RewriteResult<TSTypeNode> => {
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

const buildSignatureOnlyOrEmptyNode = (
  type: TSType,
  calls: readonly TSSignature[],
  constructs: readonly TSSignature[],
  sigContext: SignatureRewriteContext,
): RewriteResult<TSTypeNode> | undefined => {
  const total = calls.length + constructs.length;
  if (total === 0) return buildEmptyObjectNode(type, sigContext.ts);
  if (total !== 1) return undefined;
  if (calls[0]) return rewriteFunctionType(calls[0], sigContext);
  if (constructs[0]) return rewriteConstructorType(constructs[0], sigContext);
  return undefined;
};

const isLeafTypeFlags = (flags: number, ts: TypeScriptModule): boolean => {
  const f = ts.TypeFlags;
  const keywords =
    f.Any | f.Unknown | f.Never | f.Void | f.Undefined | f.Null | f.Boolean | f.String | f.Number;
  const literals =
    f.BigInt |
    f.ESSymbolLike |
    f.BooleanLiteral |
    f.StringLiteral |
    f.NumberLiteral |
    f.BigIntLiteral;
  return hasFlag(flags, keywords | literals);
};

// Emit raw literal nodes for enum members (e.g. `Role.Admin` -> `"admin"`) so local enum names never leak.
export const buildLeafTypeNode = (
  type: TSType,
  context: {
    readonly checker: TSTypeChecker;
    readonly anchorNode: TSNode;
    readonly ts: TypeScriptModule;
  },
): TSTypeNode | undefined => {
  const { checker, anchorNode, ts } = context;
  if (!isLeafTypeFlags(type.flags, ts)) return undefined;
  if (hasFlag(type.flags, ts.TypeFlags.EnumLiteral)) {
    if (type.isStringLiteral()) {
      return ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral(type.value));
    }
    if (type.isNumberLiteral()) {
      const literal = ts.factory.createNumericLiteral(String(Math.abs(type.value)));
      return ts.factory.createLiteralTypeNode(
        type.value < 0
          ? ts.factory.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, literal)
          : literal,
      );
    }
  }
  return checker.typeToTypeNode(
    type,
    anchorNode,
    ts.NodeBuilderFlags.NoTruncation | ts.NodeBuilderFlags.InTypeAlias,
  );
};

export const expandObjectTypeNode = (
  type: TSType,
  context: ObjectExpandContext,
): RewriteResult<TSTypeNode> => {
  const props = buildPropertyMembers(type, context);
  if (!props.ok) return props;
  const indexes = buildIndexMembers(type, context);
  if (!indexes.ok) return indexes;

  const nonCall = [...indexes.value, ...props.value];
  const calls = type.getCallSignatures();
  const constructs = type.getConstructSignatures();
  if (nonCall.length === 0) {
    const shortcut = buildSignatureOnlyOrEmptyNode(type, calls, constructs, context);
    if (shortcut) return shortcut;
  }

  const sigMembers = buildSignatureMembers(calls, constructs, context);
  if (!sigMembers.ok) return sigMembers;
  return {
    ok: true,
    value: context.ts.factory.createTypeLiteralNode([...sigMembers.value, ...nonCall]),
  };
};
