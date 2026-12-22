type TypeScriptModule = typeof import('typescript');
type TSCallSignatureDeclaration = import('typescript').CallSignatureDeclaration;
type TSFunctionTypeNode = import('typescript').FunctionTypeNode;
type TSNode = import('typescript').Node;
type TSParameterDeclaration = import('typescript').ParameterDeclaration;
type TSSignature = import('typescript').Signature;
type TSSymbol = import('typescript').Symbol;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
type TSTypeNode = import('typescript').TypeNode;
type TSTypeParameter = import('typescript').TypeParameter;
type TSTypeParameterDeclaration = import('typescript').TypeParameterDeclaration;
type TSTypePredicate = import('typescript').TypePredicate;

export type SignatureNodeResult<T> =
  | { ok: true; readonly value: T }
  | { ok: false; readonly message: string };

export type SignatureNodeContext = {
  readonly checker: TSTypeChecker;
  readonly anchorNode: TSNode;
  readonly ts: TypeScriptModule;
  readonly buildTypeNode: (
    type: TSType,
    extraTypeParams?: readonly string[],
  ) => SignatureNodeResult<TSTypeNode>;
};

const hasFlag = (flags: number, mask: number): boolean => (flags & mask) !== 0;

const typeIncludesUndefined = (type: TSType, ts: TypeScriptModule): boolean => {
  if (hasFlag(type.flags, ts.TypeFlags.Undefined | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
    return true;
  }
  return (
    type.isUnion() && type.types.some((member) => hasFlag(member.flags, ts.TypeFlags.Undefined))
  );
};

const buildTypeParameterDeclaration = (
  typeParam: TSTypeParameter,
  scopeTypeParams: readonly string[],
  context: SignatureNodeContext,
): SignatureNodeResult<TSTypeParameterDeclaration> => {
  const { ts, checker } = context;
  const name = typeParam.getSymbol()?.name ?? checker.typeToString(typeParam);

  const constraint = typeParam.getConstraint();
  let constraintNode: TSTypeNode | undefined;
  if (constraint) {
    const rendered = context.buildTypeNode(constraint, scopeTypeParams);
    if (!rendered.ok) return rendered;
    constraintNode = rendered.value;
  }

  const defaultType = typeParam.getDefault();
  let defaultNode: TSTypeNode | undefined;
  if (defaultType) {
    const rendered = context.buildTypeNode(defaultType, scopeTypeParams);
    if (!rendered.ok) return rendered;
    defaultNode = rendered.value;
  }

  return {
    ok: true,
    value: ts.factory.createTypeParameterDeclaration(
      undefined,
      ts.factory.createIdentifier(name),
      constraintNode,
      defaultNode,
    ),
  };
};

const collectTypeParameterNames = (
  typeParams: readonly TSTypeParameter[] | undefined,
  checker: TSTypeChecker,
): readonly string[] =>
  (typeParams ?? []).map((tp) => tp.getSymbol()?.name ?? checker.typeToString(tp));

const buildTypeParameters = (
  signature: TSSignature,
  context: SignatureNodeContext,
): SignatureNodeResult<{
  readonly declarations: readonly TSTypeParameterDeclaration[] | undefined;
  readonly names: readonly string[];
}> => {
  const typeParams = signature.getTypeParameters();
  if (!typeParams || typeParams.length === 0) {
    return { ok: true, value: { declarations: undefined, names: [] } };
  }

  const names = collectTypeParameterNames(typeParams, context.checker);
  const declarations: TSTypeParameterDeclaration[] = [];
  for (const tp of typeParams) {
    const built = buildTypeParameterDeclaration(tp, names, context);
    if (!built.ok) return built;
    declarations.push(built.value);
  }
  return { ok: true, value: { declarations, names } };
};

const findParameterDeclaration = (
  param: TSSymbol,
  ts: TypeScriptModule,
): TSParameterDeclaration | undefined => {
  const rawDecl = param.valueDeclaration ?? param.declarations?.[0];
  return rawDecl && ts.isParameter(rawDecl) ? rawDecl : undefined;
};

const isParameterOptionalOrDefaulted = (
  param: TSSymbol,
  decl: TSParameterDeclaration | undefined,
  ts: TypeScriptModule,
): boolean => {
  if (hasFlag(param.flags, ts.SymbolFlags.Optional)) return true;
  if (!decl) return false;
  return decl.questionToken !== undefined || decl.initializer !== undefined;
};

const isRequiredPositionalParam = (param: TSSymbol, ts: TypeScriptModule): boolean => {
  const decl = findParameterDeclaration(param, ts);
  if (decl?.dotDotDotToken !== undefined) return false;
  return !isParameterOptionalOrDefaulted(param, decl, ts);
};

const withUndefinedIfNeeded = (
  typeNode: TSTypeNode,
  paramType: TSType,
  ts: TypeScriptModule,
): TSTypeNode => {
  if (typeIncludesUndefined(paramType, ts)) return typeNode;
  return ts.factory.createUnionTypeNode([
    typeNode,
    ts.factory.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword),
  ]);
};

type ResolvedParameterShape = {
  readonly isRest: boolean;
  readonly useQuestionMark: boolean;
  readonly typeNode: TSTypeNode;
};

const resolveParameterShape = (
  param: TSSymbol,
  paramType: TSType,
  builtTypeNode: TSTypeNode,
  hasFollowingRequired: boolean,
  ts: TypeScriptModule,
): ResolvedParameterShape => {
  const decl = findParameterDeclaration(param, ts);
  const isRest = decl?.dotDotDotToken !== undefined;
  const optionalOrDefaulted = !isRest && isParameterOptionalOrDefaulted(param, decl, ts);
  // A defaulted parameter before a required parameter cannot use `?` in type syntax; keep `T | undefined`.
  const useQuestionMark = optionalOrDefaulted && !hasFollowingRequired;
  const typeNode =
    optionalOrDefaulted && hasFollowingRequired
      ? withUndefinedIfNeeded(builtTypeNode, paramType, ts)
      : builtTypeNode;
  return { isRest, useQuestionMark, typeNode };
};

const buildParameterDeclaration = (
  param: TSSymbol,
  hasFollowingRequired: boolean,
  scopeTypeParams: readonly string[],
  context: SignatureNodeContext,
): SignatureNodeResult<TSParameterDeclaration> => {
  const { checker, anchorNode, ts } = context;
  const paramType = checker.getTypeOfSymbolAtLocation(param, anchorNode);
  const builtType = context.buildTypeNode(paramType, scopeTypeParams);
  if (!builtType.ok) return builtType;

  const shape = resolveParameterShape(param, paramType, builtType.value, hasFollowingRequired, ts);
  return {
    ok: true,
    value: ts.factory.createParameterDeclaration(
      undefined,
      shape.isRest ? ts.factory.createToken(ts.SyntaxKind.DotDotDotToken) : undefined,
      ts.factory.createIdentifier(param.name),
      shape.useQuestionMark ? ts.factory.createToken(ts.SyntaxKind.QuestionToken) : undefined,
      shape.typeNode,
    ),
  };
};

const buildThisParameter = (
  signature: TSSignature,
  scopeTypeParams: readonly string[],
  context: SignatureNodeContext,
): SignatureNodeResult<TSParameterDeclaration | undefined> => {
  const thisParam = signature.thisParameter;
  if (!thisParam) return { ok: true, value: undefined };
  return buildParameterDeclaration(thisParam, false, scopeTypeParams, context);
};

const computeTrailingRequiredMask = (
  params: readonly TSSymbol[],
  ts: TypeScriptModule,
): readonly boolean[] => {
  const hasFollowing = Array.from({ length: params.length }, () => false);
  let seenRequired = false;
  for (let i = params.length - 1; i >= 0; i -= 1) {
    hasFollowing[i] = seenRequired;
    const param = params[i];
    if (param && isRequiredPositionalParam(param, ts)) seenRequired = true;
  }
  return hasFollowing;
};

const buildParameters = (
  signature: TSSignature,
  scopeTypeParams: readonly string[],
  context: SignatureNodeContext,
): SignatureNodeResult<readonly TSParameterDeclaration[]> => {
  const nodes: TSParameterDeclaration[] = [];
  const thisParam = buildThisParameter(signature, scopeTypeParams, context);
  if (!thisParam.ok) return thisParam;
  if (thisParam.value) nodes.push(thisParam.value);

  const params = signature.getParameters();
  const trailingRequired = computeTrailingRequiredMask(params, context.ts);
  for (const [index, param] of params.entries()) {
    const built = buildParameterDeclaration(
      param,
      trailingRequired[index] ?? false,
      scopeTypeParams,
      context,
    );
    if (!built.ok) return built;
    nodes.push(built.value);
  }
  return { ok: true, value: nodes };
};

const buildTypePredicateTarget = (
  predicate: TSTypePredicate,
  ts: TypeScriptModule,
): import('typescript').Identifier | import('typescript').ThisTypeNode => {
  if (
    predicate.kind === ts.TypePredicateKind.This ||
    predicate.kind === ts.TypePredicateKind.AssertsThis
  ) {
    return ts.factory.createThisTypeNode();
  }
  return ts.factory.createIdentifier(predicate.parameterName);
};

const buildReturnTypeNode = (
  signature: TSSignature,
  scopeTypeParams: readonly string[],
  context: SignatureNodeContext,
): SignatureNodeResult<TSTypeNode> => {
  const { checker, ts } = context;
  const predicate = checker.getTypePredicateOfSignature(signature);
  if (!predicate) return context.buildTypeNode(signature.getReturnType(), scopeTypeParams);

  let predicateTypeNode: TSTypeNode | undefined;
  if (predicate.type) {
    const built = context.buildTypeNode(predicate.type, scopeTypeParams);
    if (!built.ok) return built;
    predicateTypeNode = built.value;
  }

  const isAsserts =
    predicate.kind === ts.TypePredicateKind.AssertsThis ||
    predicate.kind === ts.TypePredicateKind.AssertsIdentifier;
  const assertsModifier = isAsserts
    ? ts.factory.createToken(ts.SyntaxKind.AssertsKeyword)
    : undefined;

  return {
    ok: true,
    value: ts.factory.createTypePredicateNode(
      assertsModifier,
      buildTypePredicateTarget(predicate, ts),
      predicateTypeNode,
    ),
  };
};

export const buildFunctionTypeNode = (
  signature: TSSignature,
  context: SignatureNodeContext,
): SignatureNodeResult<TSFunctionTypeNode> => {
  const typeParams = buildTypeParameters(signature, context);
  if (!typeParams.ok) return typeParams;
  const params = buildParameters(signature, typeParams.value.names, context);
  if (!params.ok) return params;
  const returnType = buildReturnTypeNode(signature, typeParams.value.names, context);
  if (!returnType.ok) return returnType;

  return {
    ok: true,
    value: context.ts.factory.createFunctionTypeNode(
      typeParams.value.declarations,
      params.value,
      returnType.value,
    ),
  };
};

export const buildCallSignatureDeclaration = (
  signature: TSSignature,
  context: SignatureNodeContext,
): SignatureNodeResult<TSCallSignatureDeclaration> => {
  const typeParams = buildTypeParameters(signature, context);
  if (!typeParams.ok) return typeParams;
  const params = buildParameters(signature, typeParams.value.names, context);
  if (!params.ok) return params;
  const returnType = buildReturnTypeNode(signature, typeParams.value.names, context);
  if (!returnType.ok) return returnType;

  return {
    ok: true,
    value: context.ts.factory.createCallSignature(
      typeParams.value.declarations,
      params.value,
      returnType.value,
    ),
  };
};
