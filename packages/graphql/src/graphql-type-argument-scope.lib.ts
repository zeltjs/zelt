type TS = typeof import('typescript');
type TSTypeNode = import('typescript').TypeNode;
type TSTypeChecker = import('typescript').TypeChecker;
type TSTypeParameterDeclaration = import('typescript').TypeParameterDeclaration;
type TSGenericDeclaration =
  | import('typescript').TypeAliasDeclaration
  | import('typescript').InterfaceDeclaration;

// Inside a generic declaration a node only names T (Success<T> = { value: T }).
// GqlOutput markers live in the type argument written where the generic was used,
// so each declaration the generator walks into records which node fills each T.
export type TypeArgumentScope = ReadonlyMap<TSTypeParameterDeclaration, TSTypeNode>;

export const emptyTypeArgumentScope: TypeArgumentScope = new Map();

export const resolveTypeReferenceSymbol = (
  typeNode: import('typescript').TypeReferenceNode,
  checker: TSTypeChecker,
  ts: TS,
): import('typescript').Symbol | undefined => {
  const symbol = checker.getSymbolAtLocation(typeNode.typeName);
  if (!symbol) return undefined;
  return (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
};

const toTypeParameter = (
  typeNode: import('typescript').TypeReferenceNode,
  checker: TSTypeChecker,
  ts: TS,
): TSTypeParameterDeclaration | undefined => {
  if (typeNode.typeArguments) return undefined;
  const declaration = checker.getSymbolAtLocation(typeNode.typeName)?.declarations?.[0];
  return declaration && ts.isTypeParameterDeclaration(declaration) ? declaration : undefined;
};

export const resolveTypeArgumentNode = (
  typeNode: TSTypeNode | undefined,
  scope: TypeArgumentScope,
  checker: TSTypeChecker,
  ts: TS,
): TSTypeNode | undefined => {
  if (!typeNode || !ts.isTypeReferenceNode(typeNode)) return typeNode;
  const parameter = toTypeParameter(typeNode, checker, ts);
  return (parameter && scope.get(parameter)) ?? typeNode;
};

export type GenericDeclarationEntry = {
  readonly declaration: TSGenericDeclaration;
  readonly scope: TypeArgumentScope;
};

const toGenericDeclaration = (
  reference: import('typescript').TypeReferenceNode,
  checker: TSTypeChecker,
  ts: TS,
): TSGenericDeclaration | undefined => {
  const declaration = resolveTypeReferenceSymbol(reference, checker, ts)?.declarations?.[0];
  if (!declaration) return undefined;
  return ts.isTypeAliasDeclaration(declaration) || ts.isInterfaceDeclaration(declaration)
    ? declaration
    : undefined;
};

/** Steps from a reference such as Success<T> into its declaration, binding its type parameters. */
export const enterGenericDeclaration = (
  typeNode: TSTypeNode | undefined,
  scope: TypeArgumentScope,
  checker: TSTypeChecker,
  ts: TS,
): GenericDeclarationEntry | undefined => {
  const reference = resolveTypeArgumentNode(typeNode, scope, checker, ts);
  if (!reference || !ts.isTypeReferenceNode(reference)) return undefined;
  const declaration = toGenericDeclaration(reference, checker, ts);
  if (!declaration) return undefined;
  return { declaration, scope: bindTypeArguments(reference, declaration, scope, checker, ts) };
};

const bindTypeArguments = (
  reference: import('typescript').TypeReferenceNode,
  declaration: TSGenericDeclaration,
  scope: TypeArgumentScope,
  checker: TSTypeChecker,
  ts: TS,
): TypeArgumentScope => {
  const bound = new Map(scope);
  for (const [index, parameter] of (declaration.typeParameters ?? []).entries()) {
    // Resolved before binding, so a bound node never names a parameter of this scope.
    const argument = resolveTypeArgumentNode(reference.typeArguments?.[index], scope, checker, ts);
    if (argument) bound.set(parameter, argument);
  }
  return bound;
};
