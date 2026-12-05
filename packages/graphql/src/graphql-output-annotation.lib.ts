import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  DeclarationSource,
  LinkedPropertyInfo,
  LinkedTypeInfo,
} from '@zeltjs/decorator-metadata/inspect';
import type { GqlSchemaResolver } from './analyze-gql-args.lib';
import { parseGqlScalar } from './gql-scalar.lib';
import { isNullish } from './graphql-type-name.lib';
import type { GraphqlOutputTypeInfo, GraphqlScalarRef } from './type-to-graphql.lib';

type TS = typeof import('typescript');
type TSNode = import('typescript').Node;
type TSSourceFile = import('typescript').SourceFile;
type TSTypeNode = import('typescript').TypeNode;
type TSTypeChecker = import('typescript').TypeChecker;

export type OutputAnnotationContext = {
  readonly program: import('typescript').Program;
  readonly checker: TSTypeChecker;
  readonly ts: TS;
  readonly scalarResolver: GqlSchemaResolver | undefined;
};

type AnnotatedDeclaration =
  | import('typescript').PropertySignature
  | import('typescript').PropertyDeclaration
  | import('typescript').ParameterDeclaration
  | import('typescript').GetAccessorDeclaration
  | import('typescript').MethodDeclaration;

const toImportSpecifier = (modulePath: string): string => {
  if (modulePath.startsWith('file:')) return modulePath;
  if (isAbsolute(modulePath) || modulePath.startsWith('./') || modulePath.startsWith('../')) {
    return pathToFileURL(modulePath).href;
  }
  return modulePath;
};

/** @throws {Error} */
const defaultScalarResolver: GqlSchemaResolver = async (modulePath) => {
  const imported: unknown = await import(toImportSpecifier(modulePath));
  if (typeof imported !== 'object' || imported === null) {
    throw new Error(`Module '${modulePath}' did not resolve to an object`);
  }
  return { ...imported };
};

const resolveRelativeModuleSpecifier = (sourceFile: TSSourceFile, specifier: string): string => {
  if (!specifier.startsWith('.')) return specifier;
  const resolved = resolve(dirname(sourceFile.fileName), specifier);
  return resolved.endsWith('.ts') || resolved.endsWith('.js') ? resolved : `${resolved}.ts`;
};

const findExportNameInElements = (
  elements: readonly import('typescript').ImportSpecifier[],
  localName: string,
): string | undefined => {
  for (const elem of elements) {
    if (elem.name.text !== localName) continue;
    return elem.propertyName?.text ?? elem.name.text;
  }
  return undefined;
};

const resolveImportedName = (
  importDecl: import('typescript').ImportDeclaration,
  localName: string,
  ts: TS,
): string | undefined => {
  const namedBindings = importDecl.importClause?.namedBindings;
  if (!namedBindings || !ts.isNamedImports(namedBindings)) return undefined;
  return findExportNameInElements(namedBindings.elements, localName);
};

const findIdentifierImport = (
  sourceFile: TSSourceFile,
  localName: string,
  ts: TS,
): GraphqlScalarRef | undefined => {
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const exportName = resolveImportedName(stmt, localName, ts);
    if (!exportName) continue;
    return {
      modulePath: resolveRelativeModuleSpecifier(sourceFile, stmt.moduleSpecifier.text),
      exportName,
    };
  }
  return undefined;
};

const hasExportedLocalVariable = (
  sourceFile: TSSourceFile,
  identifierName: string,
  ts: TS,
): boolean => {
  for (const stmt of sourceFile.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    const isExported = stmt.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    );
    if (!isExported) continue;
    if (
      stmt.declarationList.declarations.some(
        (decl) => ts.isIdentifier(decl.name) && decl.name.text === identifierName,
      )
    ) {
      return true;
    }
  }
  return false;
};

const resolveScalarIdentifier = (
  sourceFile: TSSourceFile,
  localName: string,
  ts: TS,
): GraphqlScalarRef | undefined => {
  const imported = findIdentifierImport(sourceFile, localName, ts);
  if (imported) return imported;
  if (hasExportedLocalVariable(sourceFile, localName, ts)) {
    return { modulePath: sourceFile.fileName, exportName: localName };
  }
  return undefined;
};

type ScalarAnnotation = {
  readonly ref: GraphqlScalarRef;
  readonly declaration: string | undefined;
};

const resolveSymbol = (
  name: TSNode,
  { checker, ts }: OutputAnnotationContext,
): import('typescript').Symbol | undefined => {
  const symbol = checker.getSymbolAtLocation(name);
  if (!symbol) return undefined;
  return (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
};

// `typeof X` names the scalar through whatever import the annotating file uses. The variable it
// resolves to is the same however many re-exports lie in between.
const findScalarDeclaration = (
  name: import('typescript').Identifier,
  ctx: OutputAnnotationContext,
): string | undefined => {
  const target = resolveSymbol(name, ctx);
  const declaration = target?.declarations?.[0];
  if (!target || !declaration || !ctx.ts.isVariableDeclaration(declaration)) return undefined;
  const sourceFile = declaration.getSourceFile();
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(declaration.getStart());
  return `${target.getName()} (${sourceFile.fileName}:${line + 1}:${character + 1})`;
};

const gqlOutputArgument = (node: TSTypeNode, ts: TS): TSTypeNode | undefined => {
  if (!ts.isTypeReferenceNode(node) || !ts.isIdentifier(node.typeName)) return undefined;
  return node.typeName.text === 'GqlOutput' ? node.typeArguments?.[0] : undefined;
};

// The `X` of `GqlOutput<typeof X>`. Nothing is unwrapped here: a wrapper around the scalar is
// read by the walk below, in step with the type the checker resolved.
const scalarIdentifierOf = (
  node: TSTypeNode,
  ts: TS,
): import('typescript').Identifier | undefined => {
  const argument = gqlOutputArgument(node, ts);
  if (!argument || !ts.isTypeQueryNode(argument)) return undefined;
  return ts.isIdentifier(argument.exprName) ? argument.exprName : undefined;
};

const scalarAnnotationOf = (
  node: TSTypeNode,
  ctx: OutputAnnotationContext,
): ScalarAnnotation | undefined => {
  const scalarName = scalarIdentifierOf(node, ctx.ts);
  const ref = scalarName && resolveScalarIdentifier(node.getSourceFile(), scalarName.text, ctx.ts);
  return scalarName && ref
    ? { ref, declaration: findScalarDeclaration(scalarName, ctx) }
    : undefined;
};

/** @throws {Error} */
const resolveScalar = async (
  { ref, declaration }: ScalarAnnotation,
  replaces: GraphqlOutputTypeInfo,
  ctx: OutputAnnotationContext,
): Promise<GraphqlOutputTypeInfo> => {
  const mod = await (ctx.scalarResolver ?? defaultScalarResolver)(ref.modulePath);
  const scalar = parseGqlScalar(mod[ref.exportName]);
  if (!scalar) {
    throw new Error(`Export '${ref.exportName}' is not a gqlScalar: ${ref.modulePath}`);
  }
  return {
    kind: 'graphqlScalar',
    name: scalar.name,
    ref,
    scalar,
    replaces,
    ...(declaration ? { declaration } : {}),
  };
};

const aliasedTypeNode = (
  node: import('typescript').TypeReferenceNode,
  ctx: OutputAnnotationContext,
): TSTypeNode | undefined => {
  if (node.typeArguments) return undefined;
  const declaration = resolveSymbol(node.typeName, ctx)?.declarations?.[0];
  if (!declaration || !ctx.ts.isTypeAliasDeclaration(declaration)) return undefined;
  return declaration.typeParameters ? undefined : declaration.type;
};

// What one step of spelling a node out leaves: parentheses and `readonly` change nothing about
// the type, and an alias without type parameters denotes exactly what it is declared as.
const spelledOutOnce = (node: TSTypeNode, ctx: OutputAnnotationContext): TSTypeNode | undefined => {
  const { ts } = ctx;
  if (ts.isParenthesizedTypeNode(node)) return node.type;
  if (ts.isTypeOperatorNode(node)) {
    return node.operator === ts.SyntaxKind.ReadonlyKeyword ? node.type : undefined;
  }
  return ts.isTypeReferenceNode(node) ? aliasedTypeNode(node, ctx) : undefined;
};

const spellOut = (node: TSTypeNode, ctx: OutputAnnotationContext): TSTypeNode => {
  const seen = new Set<TSTypeNode>();
  let current = node;
  for (let next = spelledOutOnce(current, ctx); next && !seen.has(next); ) {
    seen.add(next);
    current = next;
    next = spelledOutOnce(current, ctx);
  }
  return current;
};

// A `Promise` or `Array` declared in the program is a different type under the same spelling.
const isLibraryType = (
  symbol: import('typescript').Symbol | undefined,
  names: readonly string[],
): boolean =>
  symbol !== undefined &&
  names.includes(symbol.getName()) &&
  (symbol.declarations ?? []).some((declaration) => declaration.getSourceFile().isDeclarationFile);

// The one type argument of a reference to a type that TypeScript's own libraries declare.
const libraryTypeArgument = (
  node: TSTypeNode,
  names: readonly string[],
  ctx: OutputAnnotationContext,
): TSTypeNode | undefined => {
  if (!ctx.ts.isTypeReferenceNode(node) || node.typeArguments?.length !== 1) return undefined;
  const symbol = ctx.checker.getSymbolAtLocation(node.typeName);
  return isLibraryType(symbol, names) ? node.typeArguments[0] : undefined;
};

const elementNodeOf = (node: TSTypeNode, ctx: OutputAnnotationContext): TSTypeNode | undefined =>
  ctx.ts.isArrayTypeNode(node)
    ? node.elementType
    : libraryTypeArgument(node, ['Array', 'ReadonlyArray'], ctx);

const isNullishTypeNode = (node: TSTypeNode, ts: TS): boolean =>
  node.kind === ts.SyntaxKind.UndefinedKeyword ||
  (ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword);

const toAnnotatedDeclaration = (node: TSNode, ts: TS): AnnotatedDeclaration | undefined =>
  ts.isPropertySignature(node) ||
  ts.isPropertyDeclaration(node) ||
  ts.isParameter(node) ||
  ts.isGetAccessor(node) ||
  ts.isMethodDeclaration(node)
    ? node
    : undefined;

const findDeclarationIn = (
  node: TSNode,
  sourceFile: TSSourceFile,
  start: number,
  ts: TS,
): AnnotatedDeclaration | undefined => {
  if (start < node.getFullStart() || start >= node.getEnd()) return undefined;
  const declaration = toAnnotatedDeclaration(node, ts);
  if (declaration?.getStart(sourceFile) === start) return declaration;
  return ts.forEachChild(node, (child) => findDeclarationIn(child, sourceFile, start, ts));
};

/**
 * The declaration that type metadata located, looked up in this program. A program read at
 * another time may hold other code at that position, so the declaration must carry `name`.
 */
export const findGraphqlDeclaration = (
  source: DeclarationSource | undefined,
  name: string,
  ctx: OutputAnnotationContext,
): AnnotatedDeclaration | undefined => {
  const sourceFile = source ? ctx.program.getSourceFile(source.fileName) : undefined;
  if (!source || !sourceFile) return undefined;
  const declaration = findDeclarationIn(sourceFile, sourceFile, source.start, ctx.ts);
  const declared = declaration && ctx.checker.getSymbolAtLocation(declaration.name)?.getName();
  return declared === name ? declaration : undefined;
};

type Walk = (
  base: LinkedTypeInfo,
  node: TSTypeNode | undefined,
  ctx: OutputAnnotationContext,
) => Promise<GraphqlOutputTypeInfo>;

/** @throws {Error} */
const readProperty = async (
  prop: LinkedPropertyInfo,
  ctx: OutputAnnotationContext,
): Promise<Omit<LinkedPropertyInfo, 'type'> & { readonly type: GraphqlOutputTypeInfo }> => {
  const node = findGraphqlDeclaration(prop.source, prop.name, ctx)?.type;
  return { ...prop, type: await readAnnotated(prop.type, node, ctx, prop.optional) };
};

// A member is read through the node only when the node names exactly that member: the one
// member left of the union once null and undefined are set aside, on both sides.
/** @throws {Error} */
const readUnion = async (
  base: LinkedTypeInfo & { kind: 'union' },
  node: TSTypeNode | undefined,
  ctx: OutputAnnotationContext,
): Promise<GraphqlOutputTypeInfo> => {
  const members = base.types.filter((member) => !isNullish(member));
  const written =
    node && ctx.ts.isUnionTypeNode(node)
      ? node.types.filter((member) => !isNullishTypeNode(member, ctx.ts))
      : [];
  const memberNode = members.length === 1 && written.length === 1 ? written[0] : undefined;
  const types = await Promise.all(
    base.types.map((member) => readNode(member, isNullish(member) ? undefined : memberNode, ctx)),
  );
  return { ...base, types };
};

// A wrapper node is stepped into only while the type the checker resolved is that wrapper too.
// Where they disagree the node says nothing more about the type and is dropped.
/** @throws {Error} */
const readStructure: Walk = async (base, node, ctx) => {
  if (base.kind === 'promise') {
    const inner = node && libraryTypeArgument(node, ['Promise'], ctx);
    return { ...base, inner: await readNode(base.inner, inner, ctx) };
  }
  if (base.kind === 'array') {
    const items = node && elementNodeOf(node, ctx);
    return { ...base, items: await readNode(base.items, items, ctx) };
  }
  if (base.kind === 'union') return readUnion(base, node, ctx);
  if (base.kind !== 'object') return base;
  const properties = await Promise.all(base.properties.map((prop) => readProperty(prop, ctx)));
  return { ...base, properties };
};

/** @throws {Error} */
const readNode: Walk = async (base, written, ctx) => {
  const node = written && spellOut(written, ctx);
  const scalar = node && scalarAnnotationOf(node, ctx);
  const structure = await readStructure(base, scalar ? undefined : node, ctx);
  return scalar ? resolveScalar(scalar, structure, ctx) : structure;
};

const isUndefined = (type: LinkedTypeInfo): boolean =>
  type.kind === 'primitive' && type.type === 'undefined';

// The annotation of an optional property leaves out the undefined that the property adds, so it
// names the one member the union has besides undefined.
const optionalMember = (
  base: LinkedTypeInfo & { kind: 'union' },
  node: TSTypeNode,
  ctx: OutputAnnotationContext,
): LinkedTypeInfo | undefined => {
  if (ctx.ts.isUnionTypeNode(spellOut(node, ctx))) return undefined;
  const rest = base.types.filter((member) => !isUndefined(member));
  const [member] = rest;
  return rest.length === 1 && member && !isNullish(member) ? member : undefined;
};

/** @throws {Error} */
const readAnnotated = async (
  base: LinkedTypeInfo,
  node: TSTypeNode | undefined,
  ctx: OutputAnnotationContext,
  optional: boolean,
): Promise<GraphqlOutputTypeInfo> => {
  if (!optional || !node || base.kind !== 'union') return readNode(base, node, ctx);
  const member = optionalMember(base, node, ctx);
  if (!member) return readNode(base, node, ctx);
  const types = await Promise.all(
    base.types.map((type) => readNode(type, type === member ? node : undefined, ctx)),
  );
  return { ...base, types };
};

/**
 * Reads the output type GraphQL publishes for `base`: the type the checker resolved, with a
 * custom scalar wherever `annotation`, or the declaration of a property inside the type, spells
 * `GqlOutput<typeof X>`. `annotation` must denote exactly `base`.
 * @throws {Error}
 */
export const readGraphqlOutputType = (
  base: LinkedTypeInfo,
  annotation: TSTypeNode | undefined,
  ctx: OutputAnnotationContext,
): Promise<GraphqlOutputTypeInfo> => readNode(base, annotation, ctx);
