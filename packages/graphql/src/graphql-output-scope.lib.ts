import type {
  ClassDeclaration,
  Declaration,
  ExpressionWithTypeArguments,
  InterfaceDeclaration,
  Node,
  Program,
  Type,
  TypeAliasDeclaration,
  TypeChecker,
  TypeNode,
  TypeParameterDeclaration,
  TypeReferenceNode,
} from 'typescript';

type TSSymbol = import('typescript').Symbol;

export type OutputChecker = {
  readonly checker: TypeChecker;
  readonly ts: typeof import('typescript');
  readonly program: Program;
};

type Scope = ReadonlyMap<TSSymbol, Annotation>;
export type Annotation = { readonly node: TypeNode; readonly scope: Scope };
type Reference = TypeReferenceNode | ExpressionWithTypeArguments;

export const referenceSymbol = (
  node: Reference,
  { checker, ts }: OutputChecker,
): TSSymbol | undefined => {
  const symbol = checker.getSymbolAtLocation(
    ts.isTypeReferenceNode(node) ? node.typeName : node.expression,
  );
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
};

const bindParameters = (
  parameters: readonly TypeParameterDeclaration[],
  args: readonly TypeNode[],
  outer: Scope,
  { checker }: OutputChecker,
): Scope => {
  let scope = outer;
  for (const [index, parameter] of parameters.entries()) {
    const symbol = checker.getSymbolAtLocation(parameter.name);
    const arg = args[index];
    const value = arg
      ? { node: arg, scope: outer }
      : parameter.default && { node: parameter.default, scope };
    if (symbol && value) scope = new Map(scope).set(symbol, value);
  }
  return scope;
};

const extendedTypes = (owner: ClassDeclaration | InterfaceDeclaration, ctx: OutputChecker) =>
  owner.heritageClauses?.find((clause) => clause.token === ctx.ts.SyntaxKind.ExtendsKeyword)
    ?.types ?? [];

const readHeritage = (heritage: ExpressionWithTypeArguments, scope: Scope, ctx: OutputChecker) => {
  const declaration = referenceSymbol(heritage, ctx)?.declarations?.find(
    (node) => ctx.ts.isClassDeclaration(node) || ctx.ts.isInterfaceDeclaration(node),
  );
  return (
    declaration && {
      declaration,
      scope: bindParameters(
        declaration.typeParameters ?? [],
        heritage.typeArguments ?? [],
        scope,
        ctx,
      ),
    }
  );
};

const inheritedScope = (
  declaration: ClassDeclaration | InterfaceDeclaration,
  owner: Node,
  scope: Scope,
  ctx: OutputChecker,
  depth: number,
): Scope | undefined => {
  if (declaration === owner) return scope;
  if (depth > 24) return undefined;
  for (const heritage of extendedTypes(declaration, ctx)) {
    const base = readHeritage(heritage, scope, ctx);
    if (!base) continue;
    const inherited = inheritedScope(base.declaration, owner, base.scope, ctx, depth + 1);
    if (inherited) return inherited;
  }
  return undefined;
};

export const scopeOfOwner = (concrete: ClassDeclaration, owner: Node, ctx: OutputChecker): Scope =>
  inheritedScope(concrete, owner, new Map(), ctx, 0) ?? new Map();

const substitute = (a: Annotation, ctx: OutputChecker): Annotation | undefined => {
  const { node, scope } = a;
  if (
    ctx.ts.isParenthesizedTypeNode(node) ||
    (ctx.ts.isTypeOperatorNode(node) && node.operator === ctx.ts.SyntaxKind.ReadonlyKeyword)
  ) {
    return { node: node.type, scope };
  }
  if (!ctx.ts.isTypeReferenceNode(node)) return undefined;
  const symbol = referenceSymbol(node, ctx);
  return symbol && scope.get(symbol);
};

export const resolveParameter = (annotation: Annotation, ctx: OutputChecker): Annotation => {
  let current = annotation;
  for (let next = substitute(current, ctx); next; next = substitute(current, ctx)) current = next;
  return current;
};

const isTypeDeclaration = (decl: Declaration, { ts }: OutputChecker) =>
  ts.isTypeAliasDeclaration(decl) || ts.isInterfaceDeclaration(decl) || ts.isClassDeclaration(decl);

export const readReference = (a: Annotation, ctx: OutputChecker) =>
  ctx.ts.isTypeReferenceNode(a.node) ? readNamedReference(a.node, a.scope, ctx) : undefined;

const readNamedReference = (node: TypeReferenceNode, outer: Scope, ctx: OutputChecker) => {
  const symbol = referenceSymbol(node, ctx);
  const declaration = symbol?.declarations?.find((decl) => isTypeDeclaration(decl, ctx));
  if (!symbol || !declaration) return undefined;
  const scope = bindParameters(
    declaration.typeParameters ?? [],
    node.typeArguments ?? [],
    outer,
    ctx,
  );
  return { symbol, declaration, scope };
};

export const propertyScope = (annotation: Annotation, owner: Node, ctx: OutputChecker): Scope => {
  const ref = readReference(annotation, ctx);
  if (!ref) return annotation.scope;
  return ctx.ts.isTypeAliasDeclaration(ref.declaration)
    ? ref.scope
    : (inheritedScope(ref.declaration, owner, ref.scope, ctx, 0) ?? ref.scope);
};

export const isLibraryReference = (
  a: Annotation,
  names: readonly string[],
  ctx: OutputChecker,
): boolean => {
  if (!ctx.ts.isTypeReferenceNode(a.node)) return false;
  const symbol = referenceSymbol(a.node, ctx);
  return (
    !!symbol &&
    names.includes(symbol.getName()) &&
    (symbol.declarations?.some((decl) =>
      ctx.program.isSourceFileDefaultLibrary(decl.getSourceFile()),
    ) ??
      false)
  );
};

export const readAnnotation = (annotation: Annotation, ctx: OutputChecker) => {
  let current = resolveParameter(annotation, ctx);
  const references: Annotation[] = [];
  const visited = new Set<Node>();
  for (;;) {
    const ref = readReference(current, ctx);
    if (
      !ref ||
      !ctx.ts.isTypeAliasDeclaration(ref.declaration) ||
      isScalarMarker(ref.declaration, ctx) ||
      visited.has(current.node)
    ) {
      return { shape: current, references };
    }
    visited.add(current.node);
    references.push(current);
    current = resolveParameter({ node: ref.declaration.type, scope: ref.scope }, ctx);
  }
};

export const isScalarMarker = (decl: TypeAliasDeclaration, { ts }: OutputChecker): boolean =>
  decl.name.text === 'GqlOutput' &&
  ts.isConditionalTypeNode(decl.type) &&
  decl
    .getSourceFile()
    .statements.some(
      (statement) => ts.isTypeAliasDeclaration(statement) && statement.name.text === 'GqlScalar',
    );

export const concreteAnnotationType = (
  annotation: Annotation,
  ctx: OutputChecker,
): Type | undefined => {
  const { node } = resolveParameter(annotation, ctx);
  const isOpen = (n: Node): boolean => {
    if (ctx.ts.isTypeReferenceNode(n)) {
      const symbol = referenceSymbol(n, ctx);
      if (symbol && symbol.flags & ctx.ts.SymbolFlags.TypeParameter) return true;
    }
    return ctx.ts.forEachChild(n, (child) => isOpen(child) || undefined) ?? false;
  };
  return isOpen(node) ? undefined : ctx.checker.getTypeFromTypeNode(node);
};
