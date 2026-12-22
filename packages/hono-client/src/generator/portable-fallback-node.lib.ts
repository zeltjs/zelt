type TypeScriptModule = typeof import('typescript');
type TSEntityName = import('typescript').EntityName;
type TSNode = import('typescript').Node;
type TSProgram = import('typescript').Program;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
type TSTypeNode = import('typescript').TypeNode;
type TSTypeParameterDeclaration = import('typescript').TypeParameterDeclaration;

export type FallbackNodeContext = {
  readonly checker: TSTypeChecker;
  readonly program: TSProgram;
  readonly anchorNode: TSNode;
  readonly ts: TypeScriptModule;
  readonly typeParamNames: ReadonlySet<string>;
};

export type FallbackNodeResult =
  | { ok: true; readonly value: TSTypeNode }
  | { ok: false; readonly message: string };

const leftmostEntityName = (entityName: TSEntityName, ts: TypeScriptModule): string => {
  let current = entityName;
  while (ts.isQualifiedName(current)) {
    current = current.left;
  }
  return current.text;
};

const isDefaultLibraryGlobalName = (name: string, context: FallbackNodeContext): boolean => {
  const { checker, program, ts } = context;
  const symbol = checker.resolveName(
    name,
    undefined,
    ts.SymbolFlags.Type | ts.SymbolFlags.Namespace,
    false,
  );
  const declarations = symbol?.declarations;
  if (!declarations || declarations.length === 0) return false;
  return declarations.every((decl) => program.isSourceFileDefaultLibrary(decl.getSourceFile()));
};

const readTypeParamNames = (
  params: readonly TSTypeParameterDeclaration[] | undefined,
): readonly string[] => (params ? params.map((tp) => tp.name.text) : []);

const extendScope = (scoped: ReadonlySet<string>, extra: readonly string[]): ReadonlySet<string> =>
  extra.length === 0 ? scoped : new Set([...scoped, ...extra]);

const getLocalTypeParamNames = (node: TSNode, ts: TypeScriptModule): readonly string[] => {
  if (ts.isMappedTypeNode(node)) return [node.typeParameter.name.text];
  if (ts.isFunctionOrConstructorTypeNode(node)) return readTypeParamNames(node.typeParameters);
  if (
    ts.isCallSignatureDeclaration(node) ||
    ts.isConstructSignatureDeclaration(node) ||
    ts.isMethodSignature(node)
  ) {
    return readTypeParamNames(node.typeParameters);
  }
  return [];
};

const collectInferTypeParamNames = (
  node: TSNode,
  ts: TypeScriptModule,
  target: Set<string>,
): void => {
  if (ts.isInferTypeNode(node)) {
    target.add(node.typeParameter.name.text);
    return;
  }
  ts.forEachChild(node, (child) => {
    collectInferTypeParamNames(child, ts, target);
  });
};

const findUnresolvedInConditional = (
  node: import('typescript').ConditionalTypeNode,
  scoped: ReadonlySet<string>,
  context: FallbackNodeContext,
): string | undefined => {
  const check = findUnresolvedInNode(node.checkType, scoped, context);
  if (check) return check;
  const ext = findUnresolvedInNode(node.extendsType, scoped, context);
  if (ext) return ext;

  const inferred = new Set<string>();
  collectInferTypeParamNames(node.extendsType, context.ts, inferred);
  const trueBranch = findUnresolvedInNode(
    node.trueType,
    extendScope(scoped, [...inferred]),
    context,
  );
  if (trueBranch) return trueBranch;
  return findUnresolvedInNode(node.falseType, scoped, context);
};

const findUnresolvedInNode = (
  node: TSNode,
  scoped: ReadonlySet<string>,
  context: FallbackNodeContext,
): string | undefined => {
  const { ts } = context;
  if (ts.isConditionalTypeNode(node)) return findUnresolvedInConditional(node, scoped, context);

  if (ts.isTypeReferenceNode(node)) {
    const name = leftmostEntityName(node.typeName, ts);
    if (!scoped.has(name) && !isDefaultLibraryGlobalName(name, context)) return name;
  }

  const nextScope = extendScope(scoped, getLocalTypeParamNames(node, ts));
  return ts.forEachChild(node, (child) => findUnresolvedInNode(child, nextScope, context));
};

export const buildFallbackTypeNode = (
  type: TSType,
  context: FallbackNodeContext,
): FallbackNodeResult => {
  const { checker, anchorNode, ts } = context;
  const fallback = checker.typeToTypeNode(
    type,
    anchorNode,
    ts.NodeBuilderFlags.NoTruncation | ts.NodeBuilderFlags.InTypeAlias,
  );
  if (!fallback) {
    return {
      ok: false,
      message: `Failed to represent type: ${checker.typeToString(type, anchorNode)}`,
    };
  }
  const unresolved = findUnresolvedInNode(fallback, context.typeParamNames, context);
  if (unresolved) {
    return {
      ok: false,
      message: `Unsupported unexpanded type reference in portable output: ${unresolved}`,
    };
  }
  return { ok: true, value: fallback };
};
