type TypeScriptModule = typeof import('typescript');
type TSCallSignatureDeclaration = import('typescript').CallSignatureDeclaration;
type TSConstructSignatureDeclaration = import('typescript').ConstructSignatureDeclaration;
type TSConstructorTypeNode = import('typescript').ConstructorTypeNode;
type TSFunctionTypeNode = import('typescript').FunctionTypeNode;
type TSIndexInfo = import('typescript').IndexInfo;
type TSIndexSignatureDeclaration = import('typescript').IndexSignatureDeclaration;
type TSNode = import('typescript').Node;
type TSParameterDeclaration = import('typescript').ParameterDeclaration;
type TSProgram = import('typescript').Program;
type TSSignature = import('typescript').Signature;
type TSSignatureDeclarationBase = import('typescript').SignatureDeclarationBase;
type TSSymbol = import('typescript').Symbol;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
type TSTypeNode = import('typescript').TypeNode;
type TSTypeParameter = import('typescript').TypeParameter;
type TSTypeParameterDeclaration = import('typescript').TypeParameterDeclaration;

export type RewriteResult<T> =
  | { ok: true; readonly value: T }
  | { ok: false; readonly message: string };

export type SignatureRewriteContext = {
  readonly checker: TSTypeChecker;
  readonly program: TSProgram;
  readonly anchorNode: TSNode;
  readonly ts: TypeScriptModule;
  readonly expandType: (
    type: TSType,
    extraTypeParams?: readonly string[],
    extraValueParams?: readonly string[],
  ) => RewriteResult<TSTypeNode>;
};

const rewriteTypeParameterNode = (
  node: TSTypeParameterDeclaration,
  typeParam: TSTypeParameter,
  scopeTypeParams: readonly string[],
  context: SignatureRewriteContext,
): RewriteResult<TSTypeParameterDeclaration> => {
  const { ts } = context;
  const constraint = typeParam.getConstraint();
  let constraintNode = node.constraint;
  if (constraint) {
    const built = context.expandType(constraint, scopeTypeParams);
    if (!built.ok) return built;
    constraintNode = built.value;
  }

  const defaultType = typeParam.getDefault();
  let defaultNode = node.default;
  if (defaultType) {
    const built = context.expandType(defaultType, scopeTypeParams);
    if (!built.ok) return built;
    defaultNode = built.value;
  }

  return {
    ok: true,
    value: ts.factory.updateTypeParameterDeclaration(
      node,
      node.modifiers,
      node.name,
      constraintNode,
      defaultNode,
    ),
  };
};

const rewriteTypeParameters = (
  decl: TSSignatureDeclarationBase,
  signature: TSSignature,
  context: SignatureRewriteContext,
): RewriteResult<{
  readonly nodes: import('typescript').NodeArray<TSTypeParameterDeclaration> | undefined;
  readonly names: readonly string[];
}> => {
  const declParams = decl.typeParameters;
  const sigParams = signature.getTypeParameters();
  if (!declParams || declParams.length === 0) {
    return { ok: true, value: { nodes: undefined, names: [] } };
  }

  const names = declParams.map((tp) => tp.name.text);
  const nodes: TSTypeParameterDeclaration[] = [];
  for (const [index, tpNode] of declParams.entries()) {
    const tpType = sigParams?.[index];
    if (!tpType) {
      nodes.push(tpNode);
      continue;
    }
    const rebuilt = rewriteTypeParameterNode(tpNode, tpType, names, context);
    if (!rebuilt.ok) return rebuilt;
    nodes.push(rebuilt.value);
  }
  return { ok: true, value: { nodes: context.ts.factory.createNodeArray(nodes), names } };
};

const collectSignatureParamSymbols = (signature: TSSignature): readonly TSSymbol[] =>
  signature.thisParameter
    ? [signature.thisParameter, ...signature.getParameters()]
    : signature.getParameters();

const hasFlag = (flags: number, mask: number): boolean => (flags & mask) !== 0;

const nodeIncludesUndefined = (node: TSTypeNode | undefined, ts: TypeScriptModule): boolean => {
  if (!node) return false;
  if (node.kind === ts.SyntaxKind.UndefinedKeyword) return true;
  return (
    ts.isUnionTypeNode(node) &&
    node.types.some((member) => member.kind === ts.SyntaxKind.UndefinedKeyword)
  );
};

const typeIncludesUndefined = (type: TSType, ts: TypeScriptModule): boolean => {
  if (hasFlag(type.flags, ts.TypeFlags.Undefined | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
    return true;
  }
  return (
    type.isUnion() && type.types.some((member) => hasFlag(member.flags, ts.TypeFlags.Undefined))
  );
};

const hasParameterInitializer = (param: TSSymbol, ts: TypeScriptModule): boolean => {
  const decl = param.valueDeclaration ?? param.declarations?.[0];
  return Boolean(decl && ts.isParameter(decl) && decl.initializer !== undefined);
};

const preserveSignatureUndefined = (
  paramNode: TSParameterDeclaration,
  paramSym: TSSymbol,
  paramType: TSType,
  expandedNode: TSTypeNode,
  ts: TypeScriptModule,
): TSTypeNode => {
  const needsUndefined =
    nodeIncludesUndefined(paramNode.type, ts) ||
    (!paramNode.questionToken && hasParameterInitializer(paramSym, ts));
  if (!needsUndefined || typeIncludesUndefined(paramType, ts)) {
    return expandedNode;
  }
  const safeMember =
    ts.isFunctionTypeNode(expandedNode) || ts.isConstructorTypeNode(expandedNode)
      ? ts.factory.createParenthesizedType(expandedNode)
      : expandedNode;
  return ts.factory.createUnionTypeNode([
    safeMember,
    ts.factory.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword),
  ]);
};

const rewriteParameters = (
  decl: TSSignatureDeclarationBase,
  signature: TSSignature,
  scopeTypeParams: readonly string[],
  context: SignatureRewriteContext,
): RewriteResult<import('typescript').NodeArray<TSParameterDeclaration>> => {
  const { checker, anchorNode, ts } = context;
  const symbols = collectSignatureParamSymbols(signature);
  const nodes: TSParameterDeclaration[] = [];

  for (const [index, paramNode] of decl.parameters.entries()) {
    const paramSym = symbols[index];
    if (!paramSym) {
      nodes.push(paramNode);
      continue;
    }
    const paramType = checker.getTypeOfSymbolAtLocation(paramSym, anchorNode);
    const expanded = context.expandType(paramType, scopeTypeParams);
    if (!expanded.ok) return expanded;
    // Preserve `| undefined` for defaulted parameters that precede a required parameter.
    const finalType = preserveSignatureUndefined(
      paramNode,
      paramSym,
      paramType,
      expanded.value,
      ts,
    );
    nodes.push(
      ts.factory.updateParameterDeclaration(
        paramNode,
        paramNode.modifiers,
        paramNode.dotDotDotToken,
        paramNode.name,
        paramNode.questionToken,
        finalType,
        undefined,
      ),
    );
  }
  return { ok: true, value: ts.factory.createNodeArray(nodes) };
};

const rewriteReturnType = (
  decl: TSSignatureDeclarationBase,
  signature: TSSignature,
  scopeTypeParams: readonly string[],
  scopeValueParams: readonly string[],
  context: SignatureRewriteContext,
): RewriteResult<TSTypeNode> => {
  const { checker, ts } = context;
  if (decl.type && ts.isTypePredicateNode(decl.type)) {
    const predicate = checker.getTypePredicateOfSignature(signature);
    if (!predicate?.type) return { ok: true, value: decl.type };
    const expanded = context.expandType(predicate.type, scopeTypeParams, scopeValueParams);
    if (!expanded.ok) return expanded;
    return {
      ok: true,
      value: ts.factory.updateTypePredicateNode(
        decl.type,
        decl.type.assertsModifier,
        decl.type.parameterName,
        expanded.value,
      ),
    };
  }
  return context.expandType(signature.getReturnType(), scopeTypeParams, scopeValueParams);
};

type RewrittenSignatureParts = {
  readonly typeParameters: import('typescript').NodeArray<TSTypeParameterDeclaration> | undefined;
  readonly parameters: import('typescript').NodeArray<TSParameterDeclaration>;
  readonly returnType: TSTypeNode;
};

const rewriteSignatureParts = (
  decl: TSSignatureDeclarationBase,
  signature: TSSignature,
  context: SignatureRewriteContext,
): RewriteResult<RewrittenSignatureParts> => {
  const typeParams = rewriteTypeParameters(decl, signature, context);
  if (!typeParams.ok) return typeParams;
  const params = rewriteParameters(decl, signature, typeParams.value.names, context);
  if (!params.ok) return params;
  const valueParamNames = signature.getParameters().map((param) => param.name);
  const returnType = rewriteReturnType(
    decl,
    signature,
    typeParams.value.names,
    valueParamNames,
    context,
  );
  if (!returnType.ok) return returnType;
  return {
    ok: true,
    value: {
      typeParameters: typeParams.value.nodes,
      parameters: params.value,
      returnType: returnType.value,
    },
  };
};

// Delegate signature syntax (`this`, `const` type params, predicates, leading defaults, `abstract new`) to TS's own builder,
// then expand only the inner type slots according to the portable allowlist policy.
export const rewriteFunctionType = (
  signature: TSSignature,
  context: SignatureRewriteContext,
): RewriteResult<TSFunctionTypeNode> => {
  const { checker, anchorNode, ts } = context;
  const decl = checker.signatureToSignatureDeclaration(
    signature,
    ts.SyntaxKind.FunctionType,
    anchorNode,
    ts.NodeBuilderFlags.NoTruncation,
  );
  if (!decl || !ts.isFunctionTypeNode(decl)) {
    return { ok: false, message: 'Failed to build function type node from signature' };
  }
  const parts = rewriteSignatureParts(decl, signature, context);
  if (!parts.ok) return parts;
  return {
    ok: true,
    value: ts.factory.updateFunctionTypeNode(
      decl,
      parts.value.typeParameters,
      parts.value.parameters,
      parts.value.returnType,
    ),
  };
};

export const rewriteConstructorType = (
  signature: TSSignature,
  context: SignatureRewriteContext,
): RewriteResult<TSConstructorTypeNode> => {
  const { checker, anchorNode, ts } = context;
  const decl = checker.signatureToSignatureDeclaration(
    signature,
    ts.SyntaxKind.ConstructorType,
    anchorNode,
    ts.NodeBuilderFlags.NoTruncation,
  );
  if (!decl || !ts.isConstructorTypeNode(decl)) {
    return { ok: false, message: 'Failed to build constructor type node from signature' };
  }
  const parts = rewriteSignatureParts(decl, signature, context);
  if (!parts.ok) return parts;
  return {
    ok: true,
    value: ts.factory.updateConstructorTypeNode(
      decl,
      decl.modifiers,
      parts.value.typeParameters,
      parts.value.parameters,
      parts.value.returnType,
    ),
  };
};

export const rewriteCallSignature = (
  signature: TSSignature,
  context: SignatureRewriteContext,
): RewriteResult<TSCallSignatureDeclaration> => {
  const { checker, anchorNode, ts } = context;
  const decl = checker.signatureToSignatureDeclaration(
    signature,
    ts.SyntaxKind.CallSignature,
    anchorNode,
    ts.NodeBuilderFlags.NoTruncation,
  );
  if (!decl || !ts.isCallSignatureDeclaration(decl)) {
    return { ok: false, message: 'Failed to build call signature node from signature' };
  }
  const parts = rewriteSignatureParts(decl, signature, context);
  if (!parts.ok) return parts;
  return {
    ok: true,
    value: ts.factory.updateCallSignature(
      decl,
      parts.value.typeParameters,
      parts.value.parameters,
      parts.value.returnType,
    ),
  };
};

export const rewriteConstructSignature = (
  signature: TSSignature,
  context: SignatureRewriteContext,
): RewriteResult<TSConstructSignatureDeclaration> => {
  const { checker, anchorNode, ts } = context;
  const decl = checker.signatureToSignatureDeclaration(
    signature,
    ts.SyntaxKind.ConstructSignature,
    anchorNode,
    ts.NodeBuilderFlags.NoTruncation,
  );
  if (!decl || !ts.isConstructSignatureDeclaration(decl)) {
    return { ok: false, message: 'Failed to build construct signature node from signature' };
  }
  const parts = rewriteSignatureParts(decl, signature, context);
  if (!parts.ok) return parts;
  return {
    ok: true,
    value: ts.factory.updateConstructSignature(
      decl,
      parts.value.typeParameters,
      parts.value.parameters,
      parts.value.returnType,
    ),
  };
};

export const rewriteIndexSignature = (
  info: TSIndexInfo,
  context: SignatureRewriteContext,
): RewriteResult<TSIndexSignatureDeclaration> => {
  const { checker, anchorNode, ts } = context;
  const decl = checker.indexInfoToIndexSignatureDeclaration(
    info,
    anchorNode,
    ts.NodeBuilderFlags.NoTruncation,
  );
  if (!decl) {
    return { ok: false, message: 'Failed to build index signature node' };
  }
  const keyNode = context.expandType(info.keyType);
  if (!keyNode.ok) return keyNode;
  const valueNode = context.expandType(info.type);
  if (!valueNode.ok) return valueNode;

  const baseParam = decl.parameters[0];
  const param = baseParam
    ? ts.factory.updateParameterDeclaration(
        baseParam,
        baseParam.modifiers,
        baseParam.dotDotDotToken,
        baseParam.name,
        baseParam.questionToken,
        keyNode.value,
        undefined,
      )
    : ts.factory.createParameterDeclaration(
        undefined,
        undefined,
        ts.factory.createIdentifier('key'),
        undefined,
        keyNode.value,
      );

  return {
    ok: true,
    value: ts.factory.updateIndexSignature(decl, decl.modifiers, [param], valueNode.value),
  };
};
