import type { ModelTypeReader } from '../model/typescript/main';
import { isLibSymbol, memberAnnotation, userName } from '../model/typescript/main';

type Type = import('typescript').Type;
type Node = import('typescript').TypeNode;
type Symbol = import('typescript').Symbol;

// The checker resolves shapes. An annotation retains the names erased by substitution and union reduction.
type Annotation = {
  readonly node: Node | undefined;
  readonly arguments?: ReadonlyMap<Symbol, Annotation> | undefined;
};
export type Site = Annotation & { readonly type: Type };
export type ResolvedSite = Site & {
  readonly declaration: Symbol | undefined;
  readonly parameters: readonly object[];
  readonly alternatives: readonly Site[];
};

const reference = (
  node: import('typescript').TypeReferenceNode,
  { checker, ts }: ModelTypeReader,
) => {
  const symbol = checker.getSymbolAtLocation(node.typeName);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
};

const parametersOf = (symbol: Symbol, { ts }: ModelTypeReader) => {
  for (const d of symbol.declarations ?? []) {
    if (ts.isTypeAliasDeclaration(d) || ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d))
      return d.typeParameters;
  }
  return undefined;
};

const instantiation = (
  annotation: Annotation,
  node: Pick<import('typescript').TypeReferenceNode, 'typeArguments'>,
  symbol: Symbol,
  reader: ModelTypeReader,
) => {
  const parameters = parametersOf(symbol, reader);
  if (!parameters) return annotation.arguments;
  const bindings = new Map(annotation.arguments);
  for (const [i, parameter] of parameters.entries()) {
    const key = reader.checker.getSymbolAtLocation(parameter.name);
    const arg = node.typeArguments?.[i] ?? parameter.default;
    if (key && arg) bindings.set(key, { node: arg, arguments: annotation.arguments });
  }
  return bindings;
};

const referenced = (annotation: Annotation, reader: ModelTypeReader) => {
  const { node } = annotation;
  if (!node || !reader.ts.isTypeReferenceNode(node)) return undefined;
  const symbol = reference(node, reader);
  if (!symbol || !userName(symbol)) return undefined;
  const argument = annotation.arguments?.get(symbol);
  if (argument) return { next: argument, alias: undefined };
  return declarationBody(annotation, node, symbol, reader);
};

const declarationBody = (
  annotation: Annotation,
  node: import('typescript').TypeReferenceNode,
  symbol: Symbol,
  reader: ModelTypeReader,
) => {
  const body = symbol.declarations?.find(reader.ts.isTypeAliasDeclaration);
  const bindings = instantiation(annotation, node, symbol, reader);
  return {
    next: { node: body ? body.type : undefined, arguments: bindings },
    alias: body && !body.typeParameters ? symbol : undefined,
  };
};

const indexedProperty = (
  node: import('typescript').IndexedAccessTypeNode,
  current: Annotation,
  reader: ModelTypeReader,
): Annotation | undefined => {
  const { checker } = reader;
  const key = checker.getTypeAtLocation(node.indexType);
  if (!key.isStringLiteral() && !key.isNumberLiteral()) return undefined;
  const owner = checker.getTypeAtLocation(node.objectType);
  const property = checker.getPropertyOfType(owner, String(key.value));
  if (!property) return undefined;
  const parent = expand({ node: node.objectType, arguments: current.arguments }, reader).annotation;
  return propertyAnnotation(property, reader, parent, owner);
};

const unwrap = (current: Annotation, reader: ModelTypeReader) => {
  const { node } = current;
  if (!node) return undefined;
  if (reader.ts.isParenthesizedTypeNode(node)) return { ...current, node: node.type };
  if (reader.ts.isIndexedAccessTypeNode(node)) return indexedProperty(node, current, reader);
  return undefined;
};

const expand = (
  annotation: Annotation,
  reader: ModelTypeReader,
): { annotation: Annotation; alias: Symbol | undefined } => {
  let current = annotation;
  let alias: Symbol | undefined;
  const seen = new Set<Node>();
  while (current.node && !seen.has(current.node)) {
    seen.add(current.node);
    const next = unwrap(current, reader);
    if (next) {
      current = next;
      continue;
    }
    const ref = referenced(current, reader);
    if (!ref) break;
    alias ??= ref.alias;
    current = ref.next;
  }
  return { annotation: current, alias };
};

export const resultSite = (site: Site, reader: ModelTypeReader): Site => {
  const { annotation } = expand(site, reader);
  const { node } = annotation;
  if (!node || !reader.ts.isTypeReferenceNode(node)) return site;
  const symbol = reference(node, reader);
  if (!isLibSymbol(symbol, 'Promise') && !isLibSymbol(symbol, 'PromiseLike')) return site;
  return { type: site.type, node: node.typeArguments?.[0], arguments: annotation.arguments };
};

const argumentAt = (annotation: Annotation, reader: ModelTypeReader): Annotation => {
  const { node } = annotation;
  if (!node || !reader.ts.isTypeReferenceNode(node)) return annotation;
  const symbol = reference(node, reader);
  const arg = symbol && annotation.arguments?.get(symbol);
  return arg ? argumentAt(arg, reader) : annotation;
};

// A union's written alternatives can outnumber its resolved types. Never zip or index them by Type.
const writtenMembers = (annotation: Annotation, base: Type, reader: ModelTypeReader): Site[] => {
  const { node } = annotation;
  if (!node || !reader.ts.isUnionTypeNode(node)) return [];
  const { Null, Undefined, Never } = reader.ts.TypeFlags;
  return node.types.flatMap((child) => {
    const use = argumentAt({ node: child, arguments: annotation.arguments }, reader);
    const type = resolvedMember(reader.checker.getTypeAtLocation(use.node ?? child), base);
    return type.flags & (Null | Undefined | Never) ? [] : [{ ...use, type }];
  });
};

// A member written as Box<T> in an alias has already been instantiated by the checker.
const resolvedMember = (written: Type, base: Type): Type => {
  if (!base.isUnion() || base.types.includes(written)) return written;
  const declaration = written.aliasSymbol ?? written.getSymbol();
  if (!declaration) return written;
  const matches = base.types.filter((t) => (t.aliasSymbol ?? t.getSymbol()) === declaration);
  return matches.length === 1 ? (matches[0] ?? written) : written;
};

const inferredAlias = (type: Type) =>
  type.aliasTypeArguments?.length || !userName(type.aliasSymbol) ? undefined : type.aliasSymbol;

// A nullish wrapper can itself refer to another wrapper. Each step consumes a
// written declaration, leaving the resolved type to the checker.
const valueDeclaration = (use: Annotation, base: Type, reader: ModelTypeReader) => {
  const seen = new Set<Node>();
  let current = use;
  let alias: Symbol | undefined;
  for (;;) {
    const { annotation, alias: declared } = expand(current, reader);
    alias = declared ?? alias;
    const alternatives = writtenMembers(annotation, base, reader);
    const only = alternatives.length === 1 ? alternatives[0] : undefined;
    if (!only?.node || seen.has(only.node)) return { current, alias, annotation, alternatives };
    seen.add(only.node);
    current = only;
  }
};

const hasArguments = ({ node }: Annotation, { ts }: ModelTypeReader) =>
  node && ts.isTypeReferenceNode(node) && node.typeArguments;

// TypeScript has already distinguished concrete shapes. Preserve the declaration
// references that can be lost when different arguments resolve to that same shape.
const argumentDeclarations = (
  use: Annotation,
  reader: ModelTypeReader,
  seen: ReadonlySet<Node>,
): object[] => {
  if (!use.node || seen.has(use.node)) return [];
  const type = reader.checker.getTypeAtLocation(use.node);
  const { alias, annotation, current } = valueDeclaration(use, type, reader);
  if (alias) return [alias];
  const resolved = argumentAt(current, reader);
  const origin = hasArguments(resolved, reader) ? resolved : annotation;
  const { node } = origin;
  if (!node || seen.has(node)) return [];
  const path = new Set([...seen, use.node, node]);
  const names: object[] = [];
  reader.ts.forEachChild(node, (child) => {
    if (reader.ts.isTypeNode(child))
      names.push(
        ...argumentDeclarations({ node: child, arguments: origin.arguments }, reader, path),
      );
  });
  return names;
};

const parameterSources = (site: Annotation, reader: ModelTypeReader): readonly object[] => {
  const { node } = site;
  if (!node || !reader.ts.isTypeReferenceNode(node)) return [];
  return (node.typeArguments ?? []).flatMap((child) =>
    argumentDeclarations({ node: child, arguments: site.arguments }, reader, new Set()),
  );
};

export const inspectSite = (site: Site, base: Type, reader: ModelTypeReader): ResolvedSite => {
  const { annotation, current, alias, alternatives } = valueDeclaration(site, base, reader);
  const inferred =
    alternatives.length > 1 ? undefined : (inferredAlias(site.type) ?? inferredAlias(base));
  return {
    type: base,
    node: annotation.node,
    arguments: annotation.arguments,
    declaration: alias ?? inferred,
    alternatives,
    parameters: parameterSources(current, reader),
  };
};

const listItem = (node: Node, { ts }: ModelTypeReader) => {
  const list = ts.isTypeOperatorNode(node) ? node.type : node;
  if (ts.isArrayTypeNode(list)) return list.elementType;
  return ts.isTypeReferenceNode(list) ? list.typeArguments?.[0] : undefined;
};
export const elementSite = (site: ResolvedSite, type: Type, reader: ModelTypeReader): Site => ({
  type,
  node: site.node && listItem(site.node, reader),
  arguments: site.arguments,
});

const inheritedBindings = (owner: Type, reader: ModelTypeReader, parent: Annotation) => {
  const { checker } = reader;
  const clauses = heritageOf(owner, reader);
  let bindings = parent.arguments;
  for (const clause of clauses) {
    for (const ref of clause.types) {
      const symbol = checker.getSymbolAtLocation(ref.expression);
      if (symbol) bindings = instantiation({ ...parent, arguments: bindings }, ref, symbol, reader);
    }
  }
  return bindings;
};

const heritageOf = (owner: Type, { ts }: ModelTypeReader) => {
  const declaration = owner
    .getSymbol()
    ?.declarations?.find((d) => ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d));
  return declaration?.heritageClauses ?? [];
};

// Mapped properties keep the declaration of the original member.
const projectedOwner = (symbol: Symbol, parent: Annotation, reader: ModelTypeReader) => {
  const { node } = parent;
  const declaration = symbol.declarations?.[0];
  if (!declaration || !node || !reader.ts.isTypeReferenceNode(node)) return undefined;
  return node.typeArguments?.find((arg) => {
    const original = reader.checker.getPropertyOfType(
      reader.checker.getTypeAtLocation(arg),
      symbol.name,
    );
    return original?.declarations?.includes(declaration);
  });
};

const propertyAnnotation = (
  symbol: Symbol,
  reader: ModelTypeReader,
  parent: Annotation,
  owner: Type,
): Annotation => {
  const arg = projectedOwner(symbol, parent, reader);
  const bindings = arg
    ? expand({ node: arg, arguments: parent.arguments }, reader).annotation.arguments
    : inheritedBindings(owner, reader, parent);
  return { node: memberAnnotation(symbol, reader), arguments: bindings };
};

export const propertySite = (
  symbol: Symbol,
  reader: ModelTypeReader,
  owner?: ResolvedSite,
): Site => ({
  type: reader.checker.getTypeOfSymbol(symbol),
  ...(owner
    ? propertyAnnotation(symbol, reader, owner, owner.type)
    : { node: memberAnnotation(symbol, reader) }),
});
