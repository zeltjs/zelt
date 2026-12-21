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

export type SignatureNodeResult<T> =
  | { ok: true; readonly value: T }
  | { ok: false; readonly message: string };

export type SignatureNodeContext = {
  readonly checker: TSTypeChecker;
  readonly anchorNode: TSNode;
  readonly ts: TypeScriptModule;
  readonly buildTypeNode: (type: TSType) => SignatureNodeResult<TSTypeNode>;
};

const hasFlag = (flags: number, mask: number): boolean => (flags & mask) !== 0;

const buildTypeParameterDeclaration = (
  typeParam: TSTypeParameter,
  context: SignatureNodeContext,
): SignatureNodeResult<TSTypeParameterDeclaration> => {
  const { ts, checker } = context;
  const name = typeParam.getSymbol()?.name ?? checker.typeToString(typeParam);

  const constraint = typeParam.getConstraint();
  let constraintNode: TSTypeNode | undefined;
  if (constraint) {
    const rendered = context.buildTypeNode(constraint);
    if (!rendered.ok) return rendered;
    constraintNode = rendered.value;
  }

  const defaultType = typeParam.getDefault();
  let defaultNode: TSTypeNode | undefined;
  if (defaultType) {
    const rendered = context.buildTypeNode(defaultType);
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

const buildTypeParameters = (
  signature: TSSignature,
  context: SignatureNodeContext,
): SignatureNodeResult<readonly TSTypeParameterDeclaration[] | undefined> => {
  const typeParams = signature.getTypeParameters();
  if (!typeParams || typeParams.length === 0) return { ok: true, value: undefined };

  const nodes: TSTypeParameterDeclaration[] = [];
  for (const tp of typeParams) {
    const built = buildTypeParameterDeclaration(tp, context);
    if (!built.ok) return built;
    nodes.push(built.value);
  }
  return { ok: true, value: nodes };
};

const findParameterDeclaration = (
  param: TSSymbol,
  ts: TypeScriptModule,
): TSParameterDeclaration | undefined => {
  const rawDecl = param.valueDeclaration ?? param.declarations?.[0];
  return rawDecl && ts.isParameter(rawDecl) ? rawDecl : undefined;
};

const isOptionalParameter = (
  param: TSSymbol,
  decl: TSParameterDeclaration | undefined,
  ts: TypeScriptModule,
): boolean => {
  if (hasFlag(param.flags, ts.SymbolFlags.Optional)) return true;
  if (!decl) return false;
  return decl.questionToken !== undefined || decl.initializer !== undefined;
};

const buildParameterDeclaration = (
  param: TSSymbol,
  context: SignatureNodeContext,
): SignatureNodeResult<TSParameterDeclaration> => {
  const { checker, anchorNode, ts } = context;
  const paramType = checker.getTypeOfSymbolAtLocation(param, anchorNode);
  const builtType = context.buildTypeNode(paramType);
  if (!builtType.ok) return builtType;

  const decl = findParameterDeclaration(param, ts);
  const isRest = decl?.dotDotDotToken !== undefined;
  const isOptional = !isRest && isOptionalParameter(param, decl, ts);

  return {
    ok: true,
    value: ts.factory.createParameterDeclaration(
      undefined,
      isRest ? ts.factory.createToken(ts.SyntaxKind.DotDotDotToken) : undefined,
      ts.factory.createIdentifier(param.name),
      isOptional ? ts.factory.createToken(ts.SyntaxKind.QuestionToken) : undefined,
      builtType.value,
    ),
  };
};

const buildParameters = (
  signature: TSSignature,
  context: SignatureNodeContext,
): SignatureNodeResult<readonly TSParameterDeclaration[]> => {
  const nodes: TSParameterDeclaration[] = [];
  for (const param of signature.getParameters()) {
    const built = buildParameterDeclaration(param, context);
    if (!built.ok) return built;
    nodes.push(built.value);
  }
  return { ok: true, value: nodes };
};

export const buildFunctionTypeNode = (
  signature: TSSignature,
  context: SignatureNodeContext,
): SignatureNodeResult<TSFunctionTypeNode> => {
  const typeParams = buildTypeParameters(signature, context);
  if (!typeParams.ok) return typeParams;
  const params = buildParameters(signature, context);
  if (!params.ok) return params;
  const returnType = context.buildTypeNode(signature.getReturnType());
  if (!returnType.ok) return returnType;

  return {
    ok: true,
    value: context.ts.factory.createFunctionTypeNode(
      typeParams.value,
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
  const params = buildParameters(signature, context);
  if (!params.ok) return params;
  const returnType = context.buildTypeNode(signature.getReturnType());
  if (!returnType.ok) return returnType;

  return {
    ok: true,
    value: context.ts.factory.createCallSignature(typeParams.value, params.value, returnType.value),
  };
};
