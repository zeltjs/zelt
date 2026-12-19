import type { ModelTypeReader } from '../model/typescript/main';
import { isLibSymbol, memberAnnotation, userName } from '../model/typescript/main';

type Type = import('typescript').Type;
type Node = import('typescript').TypeNode;
type Symbol = import('typescript').Symbol;
type ReferenceNode =
  | import('typescript').TypeReferenceNode
  | import('typescript').ExpressionWithTypeArguments;
const isReference = (node: Node, { ts }: ModelTypeReader) =>
  ts.isTypeReferenceNode(node) || ts.isExpressionWithTypeArguments(node);

// The checker resolves shapes. An annotation retains the names erased by substitution and union reduction.
type Annotation = {
  readonly node: Node | undefined;
  readonly arguments?: ReadonlyMap<Symbol, Annotation> | undefined;
};
export type Site = Annotation & { readonly type: Type };
export type Argument =
  | { kind: 'implicit' }
  | { kind: 'declared'; readonly symbol: Symbol }
  | { kind: 'nested'; readonly children: readonly Argument[] };

export type ResolvedSite = Site & {
  readonly declaration: Symbol | undefined;
  readonly parameters: readonly Argument[];
  readonly alternatives: readonly Site[];
};

const reference = (node: ReferenceNode, { checker, ts }: ModelTypeReader) => {
  const symbol = checker.getSymbolAtLocation(
    ts.isTypeReferenceNode(node) ? node.typeName : node.expression,
  );
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
};

const parametersOf = (symbol: Symbol, { ts }: ModelTypeReader) => {
  for (const d of symbol.declarations ?? []) {
    if (ts.isTypeAliasDeclaration(d) || ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d))
      return d.typeParameters ?? [];
  }
  return [];
};

// A default can use earlier parameters. Explicit arguments belong to the caller's scope.
const instantiation = (
  annotation: Annotation,
  node: ReferenceNode,
  symbol: Symbol,
  reader: ModelTypeReader,
) => {
  const parameters = parametersOf(symbol, reader);
  let bindings = annotation.arguments;
  const slots: Annotation[] = [];
  for (const [i, parameter] of parameters.entries()) {
    const key = reader.checker.getSymbolAtLocation(parameter.name);
    const explicit = node.typeArguments?.[i];
    const argument = {
      node: explicit ?? parameter.default,
      arguments: explicit ? annotation.arguments : bindings,
    };
    slots.push(argument);
    if (key && argument.node) bindings = new Map(bindings).set(key, argument);
  }
  return { bindings, slots };
};

const referenced = (annotation: Annotation, reader: ModelTypeReader) => {
  const { node } = annotation;
  if (!node || !isReference(node, reader)) return undefined;
  const symbol = reference(node, reader);
  if (!symbol || !userName(symbol)) return undefined;
  const argument = annotation.arguments?.get(symbol);
  if (argument) return { next: argument, alias: undefined };
  return declarationBody(annotation, node, symbol, reader);
};

const declarationBody = (
  annotation: Annotation,
  node: ReferenceNode,
  symbol: Symbol,
  reader: ModelTypeReader,
) => {
  const body = symbol.declarations?.find(reader.ts.isTypeAliasDeclaration);
  const { bindings } = instantiation(annotation, node, symbol, reader);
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
  if (!node || !isReference(node, reader)) return site;
  const symbol = reference(node, reader);
  if (!isLibSymbol(symbol, 'Promise') && !isLibSymbol(symbol, 'PromiseLike')) return site;
  return { type: site.type, node: node.typeArguments?.[0], arguments: annotation.arguments };
};

const argumentAt = (annotation: Annotation, reader: ModelTypeReader): Annotation => {
  const { node } = annotation;
  if (!node || !isReference(node, reader)) return annotation;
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

const argumentSlots = (use: Annotation, reader: ModelTypeReader): readonly Annotation[] => {
  const { node } = use;
  if (!node || !isReference(node, reader)) return [];
  const symbol = reference(node, reader);
  if (!symbol) return [];
  return instantiation(use, node, symbol, reader).slots;
};

// TypeScript may erase an alias in any slot. Empty slots and nested argument
// boundaries matter even when the checker gives two uses the same type.
const argumentDeclaration = (
  use: Annotation,
  reader: ModelTypeReader,
  seen: ReadonlySet<Node>,
): Argument => {
  if (!use.node || seen.has(use.node)) return { kind: 'implicit' };
  const { alias, annotation, current } = valueDeclaration(
    use,
    reader.checker.getTypeAtLocation(use.node),
    reader,
  );
  if (alias) return { kind: 'declared', symbol: alias };
  return nestedArguments(
    argumentAt(current, reader),
    annotation,
    reader,
    new Set([...seen, use.node]),
  );
};

const nestedArguments = (
  current: Annotation,
  annotation: Annotation,
  reader: ModelTypeReader,
  seen: ReadonlySet<Node>,
): Argument => {
  const slots = argumentSlots(current, reader);
  const origin = slots.length ? current : annotation;
  const { node } = origin;
  if (!node) return { kind: 'implicit' };
  const path = new Set([...seen, node]);
  const nested = slots.length ? slots : typeChildren(origin, node, reader);
  const children = nested.map((child) => argumentDeclaration(child, reader, path));
  return children.some((child) => child.kind !== 'implicit')
    ? { kind: 'nested', children }
    : { kind: 'implicit' };
};

const typeChildren = (origin: Annotation, node: Node, reader: ModelTypeReader) => {
  const children: Annotation[] = [];
  reader.ts.forEachChild(node, (child) => {
    if (reader.ts.isTypeNode(child)) children.push({ node: child, arguments: origin.arguments });
  });
  return children;
};

const parameterSources = (site: Annotation, reader: ModelTypeReader): readonly Argument[] =>
  argumentSlots(argumentAt(site, reader), reader).map((child) =>
    argumentDeclaration(child, reader, new Set()),
  );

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

const heritageOf = (owner: Type, { ts }: ModelTypeReader) => {
  const declaration = owner
    .getSymbol()
    ?.declarations?.find((d) => ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d));
  return declaration?.heritageClauses ?? [];
};

const ownerCandidates = (
  parent: Annotation,
  owner: Type,
  reader: ModelTypeReader,
): readonly Node[] => {
  const { node } = parent;
  if (node && isReference(node, reader)) return node.typeArguments ?? [];
  return heritageOf(owner, reader).flatMap((clause) => clause.types);
};

// The checker retains the original declaration on mapped and inherited
// properties. A matching field name alone does not establish ownership.
const propertyOrigin = (
  symbol: Symbol,
  parent: Annotation,
  owner: Type,
  reader: ModelTypeReader,
) => {
  const declaration = symbol.declarations?.[0];
  if (!declaration) return undefined;
  const candidates = ownerCandidates(parent, owner, reader).flatMap((node) => {
    const use = argumentAt({ node, arguments: parent.arguments }, reader);
    const type = reader.checker.getTypeAtLocation(use.node ?? node);
    const original = reader.checker.getPropertyOfType(type, symbol.name);
    return original?.declarations?.includes(declaration) ? [{ use, type }] : [];
  });
  return candidates.length === 1 ? candidates[0] : undefined;
};

const propertyAnnotation = (
  symbol: Symbol,
  reader: ModelTypeReader,
  parent: Annotation,
  owner: Type,
): Annotation => {
  let annotation = parent;
  let type = owner;
  const seen = new Set<Node>();
  for (;;) {
    const origin = propertyOrigin(symbol, annotation, type, reader);
    if (!origin?.use.node || seen.has(origin.use.node)) break;
    seen.add(origin.use.node);
    annotation = expand(origin.use, reader).annotation;
    type = origin.type;
  }
  return { node: memberAnnotation(symbol, reader), arguments: annotation.arguments };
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
