import {
  buildValidatedFallbackNode,
  DEFAULT_ALLOWED_EXTERNAL_PACKAGES,
  isAllowedPackageSpecifier,
} from './portable-import-policy.lib';
import {
  buildLeafTypeNode,
  expandObjectTypeNode,
  extractTupleSkeleton,
  rewriteTupleElement,
} from './portable-object-expand.lib';

type TypeScriptModule = typeof import('typescript');
type TSImportTypeNode = import('typescript').ImportTypeNode;
type TSNode = import('typescript').Node;
type TSProgram = import('typescript').Program;
type TSSymbol = import('typescript').Symbol;
type TSTemplateLiteralTypeSpan = import('typescript').TemplateLiteralTypeSpan;
type TSTupleType = import('typescript').TupleType;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
type TSTypeNode = import('typescript').TypeNode;

export type ExpandPortableTypeContext = {
  readonly checker: TSTypeChecker;
  readonly program: TSProgram;
  // Pass a node from a clean, import-free virtual anchor file so TS never leaks bare local identifiers.
  readonly anchorNode: TSNode;
  readonly ts: TypeScriptModule;
  readonly allowedPackages?: readonly string[];
};

export type ExpandTypeNodeResult =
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

type InternalState = {
  readonly context: ExpandPortableTypeContext;
  readonly allowedPackages: readonly string[];
  readonly seen: ReadonlySet<TSType>;
  readonly typeParamNames: ReadonlySet<string>;
  readonly valueParamNames: ReadonlySet<string>;
};

const hasFlag = (flags: number, mask: number): boolean => (flags & mask) !== 0;

const isSymbolProperty = (prop: TSSymbol): boolean => String(prop.escapedName).startsWith('__@');

const readImportTypeSpecifier = (
  node: TSImportTypeNode,
  ts: TypeScriptModule,
): string | undefined => {
  if (!ts.isLiteralTypeNode(node.argument)) return undefined;
  if (!ts.isStringLiteral(node.argument.literal)) return undefined;
  return node.argument.literal.text;
};

const isHonoSpecifier = (specifier: string): boolean =>
  isAllowedPackageSpecifier(specifier, DEFAULT_ALLOWED_EXTERNAL_PACKAGES);

const buildTypeArguments = (
  typeArgs: readonly TSType[],
  state: InternalState,
): { ok: true; readonly nodes: TSTypeNode[] } | { ok: false; readonly message: string } => {
  const nodes: TSTypeNode[] = [];
  for (const arg of typeArgs) {
    const built = expandTypeInternal(arg, state);
    if (!built.ok) return built;
    nodes.push(built.value);
  }
  return { ok: true, nodes };
};

const probeAllowlistedImport = (
  type: TSType,
  state: InternalState,
): { readonly probe: TSImportTypeNode; readonly specifier: string } | undefined => {
  const { checker, anchorNode, ts } = state.context;
  const probe = checker.typeToTypeNode(type, anchorNode, ts.NodeBuilderFlags.NoTruncation);
  if (!probe || !ts.isImportTypeNode(probe)) return undefined;
  const specifier = readImportTypeSpecifier(probe, ts);
  if (!specifier || !isAllowedPackageSpecifier(specifier, state.allowedPackages)) return undefined;
  return { probe, specifier };
};

const resolveRawTypeArgs = (type: TSType, isTypeOf: boolean): readonly TSType[] => {
  if (isTypeOf) return [];
  const typeRef: TypeWithReferenceFields = type;
  return type.aliasTypeArguments ?? typeRef.typeArguments ?? [];
};

// Delegate public specifier and `typeof import(...)` detection to TypeScript's own typeToTypeNode.
const matchAllowlistedImportNode = (
  type: TSType,
  state: InternalState,
): ExpandTypeNodeResult | undefined => {
  const matched = probeAllowlistedImport(type, state);
  if (!matched) return undefined;

  const { probe, specifier } = matched;
  const rawArgs = resolveRawTypeArgs(type, probe.isTypeOf);
  // Keep Hono's parameterized helper aliases (e.g. JSONParsed<T>, TypedResponse<...>) expanded.
  if (isHonoSpecifier(specifier) && rawArgs.length > 0) return undefined;

  let typeArgNodes: readonly TSTypeNode[] | undefined;
  if (rawArgs.length > 0) {
    const built = buildTypeArguments(rawArgs, { ...state, seen: new Set([...state.seen, type]) });
    if (!built.ok) return built;
    typeArgNodes = built.nodes;
  }

  const { ts } = state.context;
  return {
    ok: true,
    value: ts.factory.createImportTypeNode(
      ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral(specifier, true)),
      probe.attributes,
      probe.qualifier,
      typeArgNodes,
      probe.isTypeOf,
    ),
  };
};

const isDefaultLibraryGlobalType = (type: TSType, state: InternalState): boolean => {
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
  state: InternalState,
): ExpandTypeNodeResult | undefined => {
  if (!isDefaultLibraryGlobalType(type, state)) return undefined;
  const symbol = type.getSymbol();
  if (!symbol) return undefined;

  const { ts } = state.context;
  const typeRef: TypeWithReferenceFields = type;
  const typeArgs = typeRef.typeArguments;
  if (!typeArgs || typeArgs.length === 0) {
    return { ok: true, value: ts.factory.createTypeReferenceNode(symbol.name) };
  }

  const built = buildTypeArguments(typeArgs, { ...state, seen: new Set([...state.seen, type]) });
  if (!built.ok) return built;
  return { ok: true, value: ts.factory.createTypeReferenceNode(symbol.name, built.nodes) };
};

// Symbol-only objects (e.g. valibot Brand/Flavor, custom unique-symbol brands) carry no JSON data.
const isBrandOnlyObjectType = (type: TSType, context: ExpandPortableTypeContext): boolean => {
  const { ts, checker } = context;
  if (!hasFlag(type.flags, ts.TypeFlags.Object)) return false;
  if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0) return false;
  if (checker.getIndexInfosOfType(type).length > 0) return false;
  const props = checker.getPropertiesOfType(type);
  return props.length > 0 && props.every(isSymbolProperty);
};

const isStrippableBrandMember = (type: TSType, state: InternalState): boolean =>
  isBrandOnlyObjectType(type, state.context) && probeAllowlistedImport(type, state) === undefined;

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
  context: ExpandPortableTypeContext,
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

const expandUnionMember = (
  member: TSType,
  collapseBool: boolean,
  state: InternalState,
): ExpandTypeNodeResult => {
  const { ts } = state.context;
  if (collapseBool && hasFlag(member.flags, ts.TypeFlags.BooleanLiteral)) {
    return { ok: true, value: ts.factory.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword) };
  }
  const built = expandTypeInternal(member, state);
  if (!built.ok) return built;
  return { ok: true, value: parenthesizeForUnion(built.value, ts) };
};

const buildUnionTypeNode = (
  type: import('typescript').UnionType,
  state: InternalState,
): ExpandTypeNodeResult => {
  const { ts } = state.context;
  const childState: InternalState = { ...state, seen: new Set([...state.seen, type]) };
  const collapseBool = hasBothBooleanLiterals(type.types, state.context);

  const nodes: TSTypeNode[] = [];
  const seenKeywordKinds = new Set<number>();
  for (const member of type.types) {
    const built = expandUnionMember(member, collapseBool, childState);
    if (!built.ok) return built;
    if (shouldSkipDuplicateToken(built.value, seenKeywordKinds, ts)) continue;
    nodes.push(built.value);
  }
  if (nodes.length === 1 && nodes[0]) return { ok: true, value: nodes[0] };
  return { ok: true, value: ts.factory.createUnionTypeNode(nodes) };
};

const buildIntersectionTypeNode = (
  type: import('typescript').IntersectionType,
  state: InternalState,
): ExpandTypeNodeResult => {
  const { ts } = state.context;
  const childState: InternalState = { ...state, seen: new Set([...state.seen, type]) };
  const kept = type.types.filter((member) => !isStrippableBrandMember(member, state));
  if (kept.length === 0) return { ok: true, value: ts.factory.createTypeLiteralNode([]) };

  const nodes: TSTypeNode[] = [];
  for (const member of kept) {
    const built = expandTypeInternal(member, childState);
    if (!built.ok) return built;
    nodes.push(kept.length > 1 ? parenthesizeForIntersection(built.value, ts) : built.value);
  }
  if (nodes.length === 1 && nodes[0]) return { ok: true, value: nodes[0] };
  return { ok: true, value: ts.factory.createIntersectionTypeNode(nodes) };
};

const buildTupleElements = (
  elements: readonly TSType[],
  elementFlags: readonly number[],
  skeleton: readonly (TSTypeNode | import('typescript').NamedTupleMember)[],
  state: InternalState,
):
  | { ok: true; readonly nodes: (TSTypeNode | import('typescript').NamedTupleMember)[] }
  | { ok: false; readonly message: string } => {
  const { ts } = state.context;
  const nodes: (TSTypeNode | import('typescript').NamedTupleMember)[] = [];
  for (const [index, elemType] of elements.entries()) {
    const built = expandTypeInternal(elemType, state);
    if (!built.ok) return built;
    const flag = elementFlags[index] ?? ts.ElementFlags.Required;
    nodes.push(rewriteTupleElement(skeleton[index], built.value, flag, ts));
  }
  return { ok: true, nodes };
};

const buildTupleTypeNode = (type: TSType, state: InternalState): ExpandTypeNodeResult => {
  const { ts } = state.context;
  const typeRef: TypeWithReferenceFields = type;
  const target = typeRef.target;
  const built = buildTupleElements(
    typeRef.typeArguments ?? [],
    target?.elementFlags ?? [],
    extractTupleSkeleton(type, state.context),
    { ...state, seen: new Set([...state.seen, type]) },
  );
  if (!built.ok) return built;

  const tupleNode = ts.factory.createTupleTypeNode(built.nodes);
  return {
    ok: true,
    value: target?.readonly
      ? ts.factory.createTypeOperatorNode(ts.SyntaxKind.ReadonlyKeyword, tupleNode)
      : tupleNode,
  };
};

const buildArrayTypeNode = (type: TSType, state: InternalState): ExpandTypeNodeResult => {
  const { ts } = state.context;
  const elementType = type.getNumberIndexType();
  const elemResult: ExpandTypeNodeResult = elementType
    ? expandTypeInternal(elementType, { ...state, seen: new Set([...state.seen, type]) })
    : { ok: true, value: ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword) };
  if (!elemResult.ok) return elemResult;

  const arrayNode = ts.factory.createArrayTypeNode(parenthesizeForArray(elemResult.value, ts));
  const isReadonly = type.getSymbol()?.name === 'ReadonlyArray';
  return {
    ok: true,
    value: isReadonly
      ? ts.factory.createTypeOperatorNode(ts.SyntaxKind.ReadonlyKeyword, arrayNode)
      : arrayNode,
  };
};

const buildTemplateSpans = (
  texts: readonly string[],
  types: readonly TSType[],
  state: InternalState,
):
  | { ok: true; readonly spans: TSTemplateLiteralTypeSpan[] }
  | { ok: false; readonly message: string } => {
  const { ts } = state.context;
  const spans: TSTemplateLiteralTypeSpan[] = [];
  for (const [index, inner] of types.entries()) {
    const built = expandTypeInternal(inner, state);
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
  state: InternalState,
): ExpandTypeNodeResult | undefined => {
  const { ts } = state.context;
  if (!hasFlag(type.flags, ts.TypeFlags.TemplateLiteral)) return undefined;
  const tpl: TemplateLiteralLikeType = type;
  if (!tpl.texts || !tpl.types) return undefined;

  const built = buildTemplateSpans(tpl.texts, tpl.types, {
    ...state,
    seen: new Set([...state.seen, type]),
  });
  if (!built.ok) return built;
  return {
    ok: true,
    value: ts.factory.createTemplateLiteralType(
      ts.factory.createTemplateHead(tpl.texts[0] ?? ''),
      built.spans,
    ),
  };
};

const buildStringMappingNode = (
  type: TSType,
  state: InternalState,
): ExpandTypeNodeResult | undefined => {
  const { ts } = state.context;
  if (!hasFlag(type.flags, ts.TypeFlags.StringMapping)) return undefined;
  const mapping: StringMappingLikeType = type;
  const name = type.getSymbol()?.name;
  if (!name || !mapping.type) return undefined;

  const inner = expandTypeInternal(mapping.type, {
    ...state,
    seen: new Set([...state.seen, type]),
  });
  if (!inner.ok) return inner;
  return {
    ok: true,
    value: ts.factory.createTypeReferenceNode(ts.factory.createIdentifier(name), [inner.value]),
  };
};

const withExtraParams = (
  state: InternalState,
  extraTypes?: readonly string[],
  extraValues?: readonly string[],
): InternalState => ({
  ...state,
  typeParamNames:
    extraTypes && extraTypes.length > 0
      ? new Set([...state.typeParamNames, ...extraTypes])
      : state.typeParamNames,
  valueParamNames:
    extraValues && extraValues.length > 0
      ? new Set([...state.valueParamNames, ...extraValues])
      : state.valueParamNames,
});

const buildFallbackTypeNode = (type: TSType, state: InternalState): ExpandTypeNodeResult =>
  buildValidatedFallbackNode(type, {
    checker: state.context.checker,
    program: state.context.program,
    anchorNode: state.context.anchorNode,
    ts: state.context.ts,
    typeParamNames: state.typeParamNames,
    valueParamNames: state.valueParamNames,
    allowedPackages: state.allowedPackages,
  });

const describeTypeCycle = (type: TSType, checker: TSTypeChecker): string => {
  const symbol = type.aliasSymbol ?? type.getSymbol();
  const declaration = symbol?.declarations?.[0];
  return symbol && declaration
    ? `${declaration.getSourceFile().fileName}#${symbol.name}`
    : checker.typeToString(type);
};

const buildCompositeTypeNode = (
  type: TSType,
  state: InternalState,
): ExpandTypeNodeResult | undefined => {
  const { checker } = state.context;
  if (type.isUnion()) return buildUnionTypeNode(type, state);
  if (type.isIntersection()) return buildIntersectionTypeNode(type, state);
  if (checker.isTupleType(type)) return buildTupleTypeNode(type, state);
  if (checker.isArrayType(type)) return buildArrayTypeNode(type, state);
  return undefined;
};

type ObjectLikeType = TSType & { readonly objectFlags?: number };

// Keep deferred mapped types (e.g. `{ [K in keyof T]: T[K] }`) on the validated fallback path instead of collapsing them to `{}`.
const isDeferredMappedType = (type: TSType, context: ExpandPortableTypeContext): boolean => {
  const { checker, anchorNode, ts } = context;
  const obj: ObjectLikeType = type;
  if (!obj.objectFlags || !hasFlag(obj.objectFlags, ts.ObjectFlags.Mapped)) return false;
  const node = checker.typeToTypeNode(
    type,
    anchorNode,
    ts.NodeBuilderFlags.NoTruncation | ts.NodeBuilderFlags.InTypeAlias,
  );
  return Boolean(node && ts.isMappedTypeNode(node));
};

const expandStructuredType = (type: TSType, state: InternalState): ExpandTypeNodeResult => {
  const specialized =
    buildTemplateLiteralNode(type, state) ??
    buildStringMappingNode(type, state) ??
    buildCompositeTypeNode(type, state) ??
    buildDefaultLibraryNode(type, state);
  if (specialized) return specialized;
  if (
    hasFlag(type.flags, state.context.ts.TypeFlags.Object) &&
    !isDeferredMappedType(type, state.context)
  ) {
    const childState: InternalState = { ...state, seen: new Set([...state.seen, type]) };
    return expandObjectTypeNode(type, {
      checker: state.context.checker,
      program: state.context.program,
      anchorNode: state.context.anchorNode,
      ts: state.context.ts,
      expandType: (inner, extraTypes, extraValues) =>
        expandTypeInternal(inner, withExtraParams(childState, extraTypes, extraValues)),
    });
  }
  return buildFallbackTypeNode(type, state);
};

const expandTypeInternal = (type: TSType, state: InternalState): ExpandTypeNodeResult => {
  const leaf = buildLeafTypeNode(type, state.context);
  if (leaf) return { ok: true, value: leaf };

  if (state.seen.has(type)) {
    return {
      ok: false,
      message: `Recursive type reference is not supported: ${describeTypeCycle(type, state.context.checker)}`,
    };
  }

  const allowlisted = matchAllowlistedImportNode(type, state);
  if (allowlisted) return allowlisted;

  return expandStructuredType(type, state);
};

export const expandPortableTypeNode = (
  type: TSType,
  context: ExpandPortableTypeContext,
): ExpandTypeNodeResult =>
  expandTypeInternal(type, {
    context,
    allowedPackages: context.allowedPackages ?? DEFAULT_ALLOWED_EXTERNAL_PACKAGES,
    seen: new Set(),
    typeParamNames: new Set(),
    valueParamNames: new Set(),
  });
