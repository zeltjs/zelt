import type { AllowedExportMatch, AllowedExternalSymbolHit } from './portable-external-symbol.lib';
import {
  buildAllowedExportIndex,
  matchAllowedExternalSymbol,
} from './portable-external-symbol.lib';
import { buildFallbackTypeNode } from './portable-fallback-node.lib';
import { DEFAULT_ALLOWED_EXTERNAL_PACKAGES } from './portable-import-policy.lib';
import { buildObjectTypeNode } from './portable-object-node.lib';

type TypeScriptModule = typeof import('typescript');
type TSKeywordTypeSyntaxKind = import('typescript').KeywordTypeSyntaxKind;
type TSNode = import('typescript').Node;
type TSProgram = import('typescript').Program;
type TSSymbol = import('typescript').Symbol;
type TSTemplateLiteralTypeSpan = import('typescript').TemplateLiteralTypeSpan;
type TSTupleType = import('typescript').TupleType;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
type TSTypeNode = import('typescript').TypeNode;

export type BuildPortableTypeContext = {
  readonly checker: TSTypeChecker;
  readonly program: TSProgram;
  readonly anchorNode: TSNode;
  readonly ts: TypeScriptModule;
  readonly allowedPackages?: readonly string[];
  readonly moduleResolutionHost?: import('typescript').ModuleResolutionHost;
};

export type BuildTypeNodeResult =
  | { ok: true; readonly value: TSTypeNode }
  | { ok: false; readonly message: string };

type TypeWithReferenceFields = TSType & {
  readonly target?: TSTupleType;
  readonly typeArguments?: readonly TSType[];
};

type TemplateLiteralLikeType = TSType & {
  readonly texts?: readonly string[];
  readonly types?: readonly TSType[];
};

type StringMappingLikeType = TSType & {
  readonly type?: TSType;
};

type InternalBuildState = {
  readonly context: BuildPortableTypeContext;
  readonly exportIndex: ReadonlyMap<TSSymbol, AllowedExportMatch>;
  readonly seen: ReadonlySet<TSType>;
  readonly typeParamNames: ReadonlySet<string>;
};

const isSymbolProperty = (prop: TSSymbol): boolean => String(prop.escapedName).startsWith('__@');

const hasFlag = (flags: number, mask: number): boolean => (flags & mask) !== 0;

const buildKeywordTypeNode = (type: TSType, ts: TypeScriptModule): TSTypeNode | undefined => {
  const f = ts.TypeFlags;
  const k = ts.SyntaxKind;
  if (hasFlag(type.flags, f.Null)) {
    return ts.factory.createLiteralTypeNode(ts.factory.createNull());
  }
  const entries: readonly (readonly [number, TSKeywordTypeSyntaxKind])[] = [
    [f.Any, k.AnyKeyword],
    [f.Unknown, k.UnknownKeyword],
    [f.Never, k.NeverKeyword],
    [f.Void, k.VoidKeyword],
    [f.Undefined, k.UndefinedKeyword],
    [f.Boolean, k.BooleanKeyword],
    [f.String, k.StringKeyword],
    [f.Number, k.NumberKeyword],
    [f.BigInt, k.BigIntKeyword],
    [f.ESSymbolLike, k.SymbolKeyword],
  ];
  const matched = entries.find(([mask]) => hasFlag(type.flags, mask));
  return matched ? ts.factory.createKeywordTypeNode(matched[1]) : undefined;
};

const buildNumericLiteralNode = (value: number, ts: TypeScriptModule): TSTypeNode => {
  if (value < 0) {
    return ts.factory.createLiteralTypeNode(
      ts.factory.createPrefixUnaryExpression(
        ts.SyntaxKind.MinusToken,
        ts.factory.createNumericLiteral(String(-value)),
      ),
    );
  }
  return ts.factory.createLiteralTypeNode(ts.factory.createNumericLiteral(String(value)));
};

const buildBigIntLiteralNode = (type: TSType, ts: TypeScriptModule): TSTypeNode | undefined => {
  if (!type.isLiteral() || typeof type.value !== 'object') return undefined;
  const literal = ts.factory.createBigIntLiteral(`${type.value.base10Value}n`);
  if (type.value.negative) {
    return ts.factory.createLiteralTypeNode(
      ts.factory.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, literal),
    );
  }
  return ts.factory.createLiteralTypeNode(literal);
};

const buildLiteralTypeNode = (
  type: TSType,
  context: BuildPortableTypeContext,
): TSTypeNode | undefined => {
  const { ts, checker, anchorNode } = context;
  if (hasFlag(type.flags, ts.TypeFlags.BooleanLiteral)) {
    const isTrue = checker.typeToString(type, anchorNode) === 'true';
    return ts.factory.createLiteralTypeNode(
      isTrue ? ts.factory.createTrue() : ts.factory.createFalse(),
    );
  }
  if (type.isStringLiteral()) {
    return ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral(type.value));
  }
  if (type.isNumberLiteral()) return buildNumericLiteralNode(type.value, ts);
  return buildBigIntLiteralNode(type, ts);
};

const buildTemplateSpans = (
  texts: readonly string[],
  types: readonly TSType[],
  state: InternalBuildState,
):
  | { ok: true; readonly spans: TSTemplateLiteralTypeSpan[] }
  | { ok: false; readonly message: string } => {
  const { ts } = state.context;
  const spans: TSTemplateLiteralTypeSpan[] = [];
  for (const [index, inner] of types.entries()) {
    const built = buildTypeNodeInternal(inner, state);
    if (!built.ok) return built;
    const chunk = texts[index + 1] ?? '';
    const literal =
      index === types.length - 1
        ? ts.factory.createTemplateTail(chunk)
        : ts.factory.createTemplateMiddle(chunk);
    spans.push(ts.factory.createTemplateLiteralTypeSpan(built.value, literal));
  }
  return { ok: true, spans };
};

const buildTemplateLiteralNode = (
  type: TSType,
  state: InternalBuildState,
): BuildTypeNodeResult | undefined => {
  const { ts } = state.context;
  if (!hasFlag(type.flags, ts.TypeFlags.TemplateLiteral)) return undefined;
  const tpl: TemplateLiteralLikeType = type;
  if (!tpl.texts || !tpl.types) return undefined;

  const nextSeen = new Set(state.seen);
  nextSeen.add(type);
  const builtSpans = buildTemplateSpans(tpl.texts, tpl.types, { ...state, seen: nextSeen });
  if (!builtSpans.ok) return builtSpans;

  return {
    ok: true,
    value: ts.factory.createTemplateLiteralType(
      ts.factory.createTemplateHead(tpl.texts[0] ?? ''),
      builtSpans.spans,
    ),
  };
};

const buildStringMappingNode = (
  type: TSType,
  state: InternalBuildState,
): BuildTypeNodeResult | undefined => {
  const { ts } = state.context;
  if (!hasFlag(type.flags, ts.TypeFlags.StringMapping)) return undefined;
  const mapping: StringMappingLikeType = type;
  const name = type.getSymbol()?.name;
  if (!name || !mapping.type) return undefined;

  const nextSeen = new Set(state.seen);
  nextSeen.add(type);
  const inner = buildTypeNodeInternal(mapping.type, { ...state, seen: nextSeen });
  if (!inner.ok) return inner;
  return {
    ok: true,
    value: ts.factory.createTypeReferenceNode(ts.factory.createIdentifier(name), [inner.value]),
  };
};

const buildTypeArguments = (
  typeArgs: readonly TSType[],
  state: InternalBuildState,
): { ok: true; readonly nodes: TSTypeNode[] } | { ok: false; readonly message: string } => {
  const nodes: TSTypeNode[] = [];
  for (const arg of typeArgs) {
    const built = buildTypeNodeInternal(arg, state);
    if (!built.ok) return built;
    nodes.push(built.value);
  }
  return { ok: true, nodes };
};

const buildAllowedExternalNode = (
  type: TSType,
  hit: AllowedExternalSymbolHit,
  state: InternalBuildState,
): BuildTypeNodeResult => {
  const { ts } = state.context;
  let typeArgNodes: readonly TSTypeNode[] | undefined;
  if (hit.typeArguments.length > 0) {
    const nextSeen = new Set(state.seen);
    nextSeen.add(type);
    const built = buildTypeArguments(hit.typeArguments, { ...state, seen: nextSeen });
    if (!built.ok) return built;
    typeArgNodes = built.nodes;
  }

  return {
    ok: true,
    value: ts.factory.createImportTypeNode(
      ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral(hit.match.specifier, true)),
      undefined,
      ts.factory.createIdentifier(hit.match.exportName),
      typeArgNodes,
    ),
  };
};

const isDefaultLibraryGlobalType = (type: TSType, state: InternalBuildState): boolean => {
  if (!type.isClassOrInterface()) return false;
  const symbol = type.getSymbol();
  if (!symbol || symbol.name === 'Object' || symbol.name === 'Function') return false;
  const declarations = symbol.declarations;
  if (!declarations || declarations.length === 0) return false;
  return declarations.every((decl) =>
    state.context.program.isSourceFileDefaultLibrary(decl.getSourceFile()),
  );
};

const buildDefaultLibraryNode = (
  type: TSType,
  state: InternalBuildState,
): BuildTypeNodeResult | undefined => {
  if (!isDefaultLibraryGlobalType(type, state)) return undefined;
  const symbol = type.getSymbol();
  if (!symbol) return undefined;

  const { ts } = state.context;
  const typeRef: TypeWithReferenceFields = type;
  const typeArgs = typeRef.typeArguments;
  if (!typeArgs || typeArgs.length === 0) {
    return { ok: true, value: ts.factory.createTypeReferenceNode(symbol.name) };
  }

  const nextSeen = new Set(state.seen);
  nextSeen.add(type);
  const built = buildTypeArguments(typeArgs, { ...state, seen: nextSeen });
  if (!built.ok) return built;
  return { ok: true, value: ts.factory.createTypeReferenceNode(symbol.name, built.nodes) };
};

// Symbol-only objects (e.g. valibot Brand/Flavor, custom unique-symbol brands) carry no JSON data.
const isBrandOnlyObjectType = (type: TSType, context: BuildPortableTypeContext): boolean => {
  const { ts, checker } = context;
  if (!hasFlag(type.flags, ts.TypeFlags.Object)) return false;
  if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0) return false;
  if (checker.getIndexInfosOfType(type).length > 0) return false;
  const props = checker.getPropertiesOfType(type);
  return props.length > 0 && props.every(isSymbolProperty);
};

const isStrippableBrandMember = (type: TSType, state: InternalBuildState): boolean =>
  matchAllowedExternalSymbol(type, state.exportIndex) === undefined &&
  isBrandOnlyObjectType(type, state.context);

const parenthesizeForUnion = (node: TSTypeNode, ts: TypeScriptModule): TSTypeNode =>
  ts.isFunctionTypeNode(node) || ts.isConstructorTypeNode(node)
    ? ts.factory.createParenthesizedType(node)
    : node;

const parenthesizeForIntersection = (node: TSTypeNode, ts: TypeScriptModule): TSTypeNode =>
  ts.isUnionTypeNode(node) || ts.isFunctionTypeNode(node) || ts.isConstructorTypeNode(node)
    ? ts.factory.createParenthesizedType(node)
    : node;

const parenthesizeForArray = (node: TSTypeNode, ts: TypeScriptModule): TSTypeNode =>
  ts.isUnionTypeNode(node) ||
  ts.isIntersectionTypeNode(node) ||
  ts.isFunctionTypeNode(node) ||
  ts.isConstructorTypeNode(node) ||
  ts.isTypeOperatorNode(node)
    ? ts.factory.createParenthesizedType(node)
    : node;

const hasBothBooleanLiterals = (
  members: readonly TSType[],
  context: BuildPortableTypeContext,
): boolean => {
  const { ts, checker, anchorNode } = context;
  let seenTrue = false;
  let seenFalse = false;
  for (const member of members) {
    if (!hasFlag(member.flags, ts.TypeFlags.BooleanLiteral)) continue;
    const label = checker.typeToString(member, anchorNode);
    if (label === 'true') seenTrue = true;
    if (label === 'false') seenFalse = true;
  }
  return seenTrue && seenFalse;
};

const buildUnionMemberNode = (
  member: TSType,
  collapseBool: boolean,
  state: InternalBuildState,
): BuildTypeNodeResult => {
  const { ts } = state.context;
  if (collapseBool && hasFlag(member.flags, ts.TypeFlags.BooleanLiteral)) {
    return { ok: true, value: ts.factory.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword) };
  }
  const built = buildTypeNodeInternal(member, state);
  if (!built.ok) return built;
  return { ok: true, value: parenthesizeForUnion(built.value, ts) };
};

const shouldSkipDuplicateToken = (
  node: TSTypeNode,
  seenKeywordKinds: Set<number>,
  ts: TypeScriptModule,
): boolean => {
  if (!ts.isToken(node)) return false;
  if (seenKeywordKinds.has(node.kind)) return true;
  seenKeywordKinds.add(node.kind);
  return false;
};

const buildUnionTypeNode = (
  type: import('typescript').UnionType,
  state: InternalBuildState,
): BuildTypeNodeResult => {
  const { ts } = state.context;
  const childState: InternalBuildState = { ...state, seen: new Set([...state.seen, type]) };
  const collapseBool = hasBothBooleanLiterals(type.types, state.context);

  const nodes: TSTypeNode[] = [];
  const seenKeywordKinds = new Set<number>();
  for (const member of type.types) {
    const built = buildUnionMemberNode(member, collapseBool, childState);
    if (!built.ok) return built;
    if (shouldSkipDuplicateToken(built.value, seenKeywordKinds, ts)) continue;
    nodes.push(built.value);
  }
  if (nodes.length === 1 && nodes[0]) return { ok: true, value: nodes[0] };
  return { ok: true, value: ts.factory.createUnionTypeNode(nodes) };
};

const buildIntersectionTypeNode = (
  type: import('typescript').IntersectionType,
  state: InternalBuildState,
): BuildTypeNodeResult => {
  const { ts } = state.context;
  const childState: InternalBuildState = { ...state, seen: new Set([...state.seen, type]) };
  const kept = type.types.filter((member) => !isStrippableBrandMember(member, state));
  if (kept.length === 0) return { ok: true, value: ts.factory.createTypeLiteralNode([]) };

  const nodes: TSTypeNode[] = [];
  for (const member of kept) {
    const built = buildTypeNodeInternal(member, childState);
    if (!built.ok) return built;
    nodes.push(kept.length > 1 ? parenthesizeForIntersection(built.value, ts) : built.value);
  }
  if (nodes.length === 1 && nodes[0]) return { ok: true, value: nodes[0] };
  return { ok: true, value: ts.factory.createIntersectionTypeNode(nodes) };
};

const wrapTupleElement = (
  node: TSTypeNode,
  elementFlag: number,
  ts: TypeScriptModule,
): TSTypeNode => {
  if (hasFlag(elementFlag, ts.ElementFlags.Rest)) {
    return ts.factory.createRestTypeNode(
      ts.factory.createArrayTypeNode(parenthesizeForArray(node, ts)),
    );
  }
  if (hasFlag(elementFlag, ts.ElementFlags.Variadic)) {
    return ts.factory.createRestTypeNode(node);
  }
  if (hasFlag(elementFlag, ts.ElementFlags.Optional)) {
    return ts.factory.createOptionalTypeNode(parenthesizeForArray(node, ts));
  }
  return node;
};

const buildTupleElements = (
  elements: readonly TSType[],
  elementFlags: readonly number[],
  state: InternalBuildState,
): { ok: true; readonly nodes: TSTypeNode[] } | { ok: false; readonly message: string } => {
  const { ts } = state.context;
  const nodes: TSTypeNode[] = [];
  for (const [index, elementType] of elements.entries()) {
    const built = buildTypeNodeInternal(elementType, state);
    if (!built.ok) return built;
    const flag = elementFlags[index] ?? ts.ElementFlags.Required;
    nodes.push(wrapTupleElement(built.value, flag, ts));
  }
  return { ok: true, nodes };
};

const buildTupleTypeNode = (type: TSType, state: InternalBuildState): BuildTypeNodeResult => {
  const { ts } = state.context;
  const typeRef: TypeWithReferenceFields = type;
  const target = typeRef.target;

  const built = buildTupleElements(typeRef.typeArguments ?? [], target?.elementFlags ?? [], {
    ...state,
    seen: new Set([...state.seen, type]),
  });
  if (!built.ok) return built;

  const tupleNode = ts.factory.createTupleTypeNode(built.nodes);
  return {
    ok: true,
    value: target?.readonly
      ? ts.factory.createTypeOperatorNode(ts.SyntaxKind.ReadonlyKeyword, tupleNode)
      : tupleNode,
  };
};

const buildArrayTypeNode = (type: TSType, state: InternalBuildState): BuildTypeNodeResult => {
  const { ts } = state.context;
  const elementType = type.getNumberIndexType();
  const elemNodeResult: BuildTypeNodeResult = elementType
    ? buildTypeNodeInternal(elementType, { ...state, seen: new Set([...state.seen, type]) })
    : { ok: true, value: ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword) };
  if (!elemNodeResult.ok) return elemNodeResult;

  const arrayNode = ts.factory.createArrayTypeNode(parenthesizeForArray(elemNodeResult.value, ts));
  const isReadonly = type.getSymbol()?.name === 'ReadonlyArray';
  return {
    ok: true,
    value: isReadonly
      ? ts.factory.createTypeOperatorNode(ts.SyntaxKind.ReadonlyKeyword, arrayNode)
      : arrayNode,
  };
};

const describeTypeCycle = (type: TSType, checker: TSTypeChecker): string => {
  const symbol = type.aliasSymbol ?? type.getSymbol();
  const declaration = symbol?.declarations?.[0];
  if (symbol && declaration) {
    return `${declaration.getSourceFile().fileName}#${symbol.name}`;
  }
  return checker.typeToString(type);
};

const buildLeafTypeNode = (
  type: TSType,
  context: BuildPortableTypeContext,
): TSTypeNode | undefined =>
  buildKeywordTypeNode(type, context.ts) ?? buildLiteralTypeNode(type, context);

const buildCompositeTypeNode = (
  type: TSType,
  state: InternalBuildState,
): BuildTypeNodeResult | undefined => {
  const { checker } = state.context;
  if (type.isUnion()) return buildUnionTypeNode(type, state);
  if (type.isIntersection()) return buildIntersectionTypeNode(type, state);
  if (checker.isTupleType(type)) return buildTupleTypeNode(type, state);
  if (checker.isArrayType(type)) return buildArrayTypeNode(type, state);
  return undefined;
};

const withExtraTypeParams = (
  state: InternalBuildState,
  extraTypeParams?: readonly string[],
): InternalBuildState => {
  if (!extraTypeParams || extraTypeParams.length === 0) return state;
  return { ...state, typeParamNames: new Set([...state.typeParamNames, ...extraTypeParams]) };
};

const buildStructuredTypeNode = (type: TSType, state: InternalBuildState): BuildTypeNodeResult => {
  const specialized =
    buildTemplateLiteralNode(type, state) ??
    buildStringMappingNode(type, state) ??
    buildCompositeTypeNode(type, state) ??
    buildDefaultLibraryNode(type, state);
  if (specialized) return specialized;
  if (hasFlag(type.flags, state.context.ts.TypeFlags.Object)) {
    const childState: InternalBuildState = { ...state, seen: new Set([...state.seen, type]) };
    return buildObjectTypeNode(type, {
      checker: state.context.checker,
      anchorNode: state.context.anchorNode,
      ts: state.context.ts,
      buildTypeNode: (inner, extraTypeParams) =>
        buildTypeNodeInternal(inner, withExtraTypeParams(childState, extraTypeParams)),
    });
  }
  return buildFallbackTypeNode(type, {
    checker: state.context.checker,
    program: state.context.program,
    anchorNode: state.context.anchorNode,
    ts: state.context.ts,
    typeParamNames: state.typeParamNames,
  });
};

const buildTypeNodeInternal = (type: TSType, state: InternalBuildState): BuildTypeNodeResult => {
  const leaf = buildLeafTypeNode(type, state.context);
  if (leaf) return { ok: true, value: leaf };

  if (state.seen.has(type)) {
    return {
      ok: false,
      message: `Recursive type reference is not supported: ${describeTypeCycle(type, state.context.checker)}`,
    };
  }

  const externalHit = matchAllowedExternalSymbol(type, state.exportIndex);
  if (externalHit) return buildAllowedExternalNode(type, externalHit, state);

  return buildStructuredTypeNode(type, state);
};

export const buildPortableTypeNode = (
  type: TSType,
  context: BuildPortableTypeContext,
): BuildTypeNodeResult => {
  const allowedPackages = context.allowedPackages ?? DEFAULT_ALLOWED_EXTERNAL_PACKAGES;
  return buildTypeNodeInternal(type, {
    context,
    exportIndex: buildAllowedExportIndex(allowedPackages, context),
    seen: new Set(),
    typeParamNames: new Set(),
  });
};
