import type { ModelTypeReader } from '../model/typescript/main';
import { declaredName, isLibSymbol, memberAnnotation, userName } from '../model/typescript/main';

type Type = import('typescript').Type;
type Node = import('typescript').TypeNode;
type Symbol = import('typescript').Symbol;

// The checker resolves shapes. An annotation retains the names erased by substitution and union reduction.
type Annotation = {
  readonly node: Node | undefined;
  readonly arguments?: ReadonlyMap<Symbol, Annotation> | undefined;
};
export type Site = Annotation & { readonly type: Type };
export type BaseSite = Site & {
  readonly definition: { readonly source: object; readonly name: string | undefined };
  readonly cacheKey: object;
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
  node: import('typescript').TypeReferenceNode,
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

const expand = (annotation: Annotation, reader: ModelTypeReader) => {
  let current = annotation;
  let alias: Symbol | undefined;
  const seen = new Set<Node>();
  while (current.node && !seen.has(current.node)) {
    seen.add(current.node);
    if (reader.ts.isParenthesizedTypeNode(current.node)) {
      current = { ...current, node: current.node.type };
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
const writtenMembers = (annotation: Annotation, reader: ModelTypeReader): Site[] => {
  const { node } = annotation;
  if (!node || !reader.ts.isUnionTypeNode(node)) return [];
  const { Null, Undefined, Never } = reader.ts.TypeFlags;
  return node.types.flatMap((child) => {
    const use = argumentAt({ node: child, arguments: annotation.arguments }, reader);
    const type = reader.checker.getTypeAtLocation(use.node ?? child);
    return type.flags & (Null | Undefined | Never) ? [] : [{ ...use, type }];
  });
};

const inferredAlias = (type: Type) =>
  type.aliasTypeArguments?.length || !userName(type.aliasSymbol) ? undefined : type.aliasSymbol;

export const inspectSite = (site: Site, base: Type, reader: ModelTypeReader): BaseSite => {
  const outer = expand(site, reader);
  const written = writtenMembers(outer.annotation, reader);
  const only = written.length === 1 ? written[0] : undefined;
  const inner = only ? expand(only, reader) : outer;
  const alias = outer.alias ?? inner.alias ?? inferredAlias(site.type) ?? inferredAlias(base);
  const alternatives = only ? writtenMembers(inner.annotation, reader) : written;
  const definition = definitionOf(alias, base, alternatives);

  return {
    type: base,
    node: inner.annotation.node,
    arguments: inner.annotation.arguments,
    definition,
    cacheKey: cacheKey(site, alias, base),
    alternatives,
  };
};

const definitionOf = (alias: Symbol | undefined, base: Type, alternatives: readonly Site[]) => {
  if (alias) return { source: alias, name: alias.name };
  if (alternatives.length > 1 && !base.isUnion()) return { source: base, name: undefined };
  return { source: base, name: declaredName(base) };
};

const cacheKey = (site: Site, alias: Symbol | undefined, base: Type) =>
  alias ?? (site.arguments ? site : (site.node ?? base));

const listItem = (node: Node, { ts }: ModelTypeReader) => {
  const list = ts.isTypeOperatorNode(node) ? node.type : node;
  if (ts.isArrayTypeNode(list)) return list.elementType;
  return ts.isTypeReferenceNode(list) ? list.typeArguments?.[0] : undefined;
};
export const elementSite = (site: BaseSite, type: Type, reader: ModelTypeReader): Site => ({
  type,
  node: site.node && listItem(site.node, reader),
  arguments: site.arguments,
});

export const propertySite = (symbol: Symbol, reader: ModelTypeReader, owner?: BaseSite): Site => ({
  type: reader.checker.getTypeOfSymbol(symbol),
  node: memberAnnotation(symbol, reader),
  arguments: owner?.arguments,
});
