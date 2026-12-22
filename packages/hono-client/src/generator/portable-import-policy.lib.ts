import { isAbsolute, resolve } from 'node:path';

type TypeScriptModule = typeof import('typescript');
type TSEntityName = import('typescript').EntityName;
type TSImportTypeNode = import('typescript').ImportTypeNode;
type TSNode = import('typescript').Node;
type TSProgram = import('typescript').Program;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
type TSTypeNode = import('typescript').TypeNode;
type TSTypeParameterDeclaration = import('typescript').TypeParameterDeclaration;

export const DEFAULT_ALLOWED_EXTERNAL_PACKAGES: readonly string[] = ['hono'];

export type PortableImportCheckError =
  | { kind: 'local_reference_leaked'; readonly reference: string }
  | { kind: 'external_reference_leaked'; readonly reference: string };

export type PortableImportCheckResult =
  | { ok: true; value: undefined }
  | { ok: false; readonly error: PortableImportCheckError };

const NODE_MODULES_SEGMENT = '/node_modules/';

export const mergeAllowedExternalPackages = (
  extraPackages?: readonly string[],
): readonly string[] => {
  const merged = new Set(DEFAULT_ALLOWED_EXTERNAL_PACKAGES);
  for (const pkg of extraPackages ?? []) {
    const trimmed = pkg.trim();
    if (trimmed.length > 0) merged.add(trimmed);
  }
  return [...merged];
};

const normalizePathSeparators = (pathText: string): string =>
  pathText.replace(/\\+/g, '/').replace(/\/+/g, '/');

const isWindowsAbsolutePath = (pathText: string): boolean => /^[A-Za-z]:[\\/]/.test(pathText);

const normalizeAbsolutePath = (pathText: string): string => {
  const absolutePath = isWindowsAbsolutePath(pathText) ? pathText : resolve(pathText);
  return normalizePathSeparators(absolutePath);
};

const normalizeProjectRoot = (projectRoot: string): string => {
  const normalized = normalizeAbsolutePath(projectRoot);
  return normalized.endsWith('/') ? normalized : `${normalized}/`;
};

const isNodeModulesPath = (pathText: string): boolean =>
  normalizePathSeparators(pathText).includes(NODE_MODULES_SEGMENT);

const isRelativeSpecifier = (specifier: string): boolean =>
  specifier.startsWith('./') || specifier.startsWith('../');

const isAbsoluteModulePath = (specifier: string): boolean =>
  isAbsolute(specifier) || isWindowsAbsolutePath(specifier);

export const isAllowedPackageSpecifier = (
  specifier: string,
  allowedPackages: readonly string[] = DEFAULT_ALLOWED_EXTERNAL_PACKAGES,
): boolean => allowedPackages.some((pkg) => specifier === pkg || specifier.startsWith(`${pkg}/`));

const isLocalProjectPath = (specifier: string, normalizedProjectRoot: string): boolean => {
  if (!isAbsoluteModulePath(specifier)) return false;
  if (isNodeModulesPath(specifier)) return false;
  return normalizeAbsolutePath(specifier).startsWith(normalizedProjectRoot);
};

const classifyLeakedSpecifier = (
  specifier: string,
  normalizedProjectRoot: string,
  allowedPackages: readonly string[],
): PortableImportCheckError | undefined => {
  const normalized = normalizePathSeparators(specifier);
  if (isRelativeSpecifier(normalized)) {
    return { kind: 'local_reference_leaked', reference: normalized };
  }
  if (isLocalProjectPath(normalized, normalizedProjectRoot)) {
    return { kind: 'local_reference_leaked', reference: normalized };
  }
  if (!isAllowedPackageSpecifier(normalized, allowedPackages)) {
    return { kind: 'external_reference_leaked', reference: normalized };
  }
  return undefined;
};

const readImportTypeSpecifier = (
  node: TSImportTypeNode,
  ts: TypeScriptModule,
): string | undefined => {
  if (!ts.isLiteralTypeNode(node.argument)) return undefined;
  if (!ts.isStringLiteral(node.argument.literal)) return undefined;
  return node.argument.literal.text;
};

const readModuleSpecifier = (node: TSNode, ts: TypeScriptModule): string | undefined => {
  if (ts.isImportTypeNode(node)) return readImportTypeSpecifier(node, ts);
  if (
    (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
    node.moduleSpecifier &&
    ts.isStringLiteral(node.moduleSpecifier)
  ) {
    return node.moduleSpecifier.text;
  }
  return undefined;
};

const collectModuleSpecifiers = (root: TSNode, ts: TypeScriptModule): string[] => {
  const specifiers: string[] = [];
  const visit = (node: TSNode): void => {
    const specifier = readModuleSpecifier(node, ts);
    if (specifier) specifiers.push(specifier);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return specifiers;
};

// Inspect only real import/export specifier nodes so string literal types cannot cause false positives.
export const assertPortableImportsInNode = (
  root: TSNode,
  projectRoot: string,
  ts: TypeScriptModule,
  allowedPackages: readonly string[] = DEFAULT_ALLOWED_EXTERNAL_PACKAGES,
): PortableImportCheckResult => {
  const normalizedProjectRoot = normalizeProjectRoot(projectRoot);
  for (const specifier of collectModuleSpecifiers(root, ts)) {
    const error = classifyLeakedSpecifier(specifier, normalizedProjectRoot, allowedPackages);
    if (error) return { ok: false, error };
  }
  return { ok: true, value: undefined };
};

type FallbackValidationContext = {
  readonly checker: TSTypeChecker;
  readonly program: TSProgram;
  readonly ts: TypeScriptModule;
};

const leftmostEntityName = (entityName: TSEntityName, ts: TypeScriptModule): string => {
  let current = entityName;
  while (ts.isQualifiedName(current)) {
    current = current.left;
  }
  return current.text;
};

const isDefaultLibraryGlobalName = (
  name: string,
  meaning: number,
  context: FallbackValidationContext,
): boolean => {
  const { checker, program } = context;
  const symbol = checker.resolveName(name, undefined, meaning, false);
  if (!symbol) return false;
  // Built-in `globalThis` is synthesized by TypeScript with no declaration nodes.
  if (name === 'globalThis') return true;
  const declarations = symbol.declarations;
  if (!declarations || declarations.length === 0) return false;
  return declarations.every((decl) => program.isSourceFileDefaultLibrary(decl.getSourceFile()));
};

type FallbackScope = {
  readonly types: ReadonlySet<string>;
  readonly values: ReadonlySet<string>;
};

const readTypeParamNames = (
  params: readonly TSTypeParameterDeclaration[] | undefined,
): readonly string[] => (params ? params.map((tp) => tp.name.text) : []);

const collectBindingNameIdentifiers = (
  name: import('typescript').BindingName,
  ts: TypeScriptModule,
  target: string[],
): void => {
  if (ts.isIdentifier(name)) {
    target.push(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) {
      collectBindingNameIdentifiers(element.name, ts, target);
    }
  }
};

const readValueParamNames = (
  params: readonly import('typescript').ParameterDeclaration[] | undefined,
  ts: TypeScriptModule,
): readonly string[] => {
  if (!params || params.length === 0) return [];
  const names: string[] = [];
  for (const param of params) {
    collectBindingNameIdentifiers(param.name, ts, names);
  }
  return names;
};

const extendSet = (base: ReadonlySet<string>, extra: readonly string[]): ReadonlySet<string> =>
  extra.length === 0 ? base : new Set([...base, ...extra]);

const extendScope = (
  scope: FallbackScope,
  extraTypes: readonly string[],
  extraValues: readonly string[] = [],
): FallbackScope => ({
  types: extendSet(scope.types, extraTypes),
  values: extendSet(scope.values, extraValues),
});

const extendScopeForNode = (
  node: TSNode,
  scope: FallbackScope,
  ts: TypeScriptModule,
): FallbackScope => {
  if (ts.isMappedTypeNode(node)) return extendScope(scope, [node.typeParameter.name.text]);
  if (
    ts.isFunctionOrConstructorTypeNode(node) ||
    ts.isCallSignatureDeclaration(node) ||
    ts.isConstructSignatureDeclaration(node) ||
    ts.isMethodSignature(node)
  ) {
    return extendScope(
      scope,
      readTypeParamNames(node.typeParameters),
      readValueParamNames(node.parameters, ts),
    );
  }
  return scope;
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
  scope: FallbackScope,
  context: FallbackValidationContext,
): string | undefined => {
  const check = findUnresolvedTypeReference(node.checkType, scope, context);
  if (check) return check;
  const ext = findUnresolvedTypeReference(node.extendsType, scope, context);
  if (ext) return ext;

  const inferred = new Set<string>();
  collectInferTypeParamNames(node.extendsType, context.ts, inferred);
  const trueBranch = findUnresolvedTypeReference(
    node.trueType,
    extendScope(scope, [...inferred]),
    context,
  );
  if (trueBranch) return trueBranch;
  return findUnresolvedTypeReference(node.falseType, scope, context);
};

const checkUnresolvedReferenceNode = (
  node: TSNode,
  scope: FallbackScope,
  context: FallbackValidationContext,
): string | undefined => {
  const { ts } = context;
  if (ts.isTypeReferenceNode(node)) {
    const name = leftmostEntityName(node.typeName, ts);
    const meaning = ts.SymbolFlags.Type | ts.SymbolFlags.Namespace;
    if (!scope.types.has(name) && !isDefaultLibraryGlobalName(name, meaning, context)) return name;
  }
  if (ts.isTypeQueryNode(node)) {
    const name = leftmostEntityName(node.exprName, ts);
    const meaning = ts.SymbolFlags.Value | ts.SymbolFlags.Namespace;
    if (!scope.values.has(name) && !isDefaultLibraryGlobalName(name, meaning, context)) {
      return `typeof ${name}`;
    }
  }
  return undefined;
};

const findUnresolvedTypeReference = (
  node: TSNode,
  scope: FallbackScope,
  context: FallbackValidationContext,
): string | undefined => {
  const { ts } = context;
  if (ts.isConditionalTypeNode(node)) return findUnresolvedInConditional(node, scope, context);

  const unresolved = checkUnresolvedReferenceNode(node, scope, context);
  if (unresolved) return unresolved;

  const nextScope = extendScopeForNode(node, scope, ts);
  return ts.forEachChild(node, (child) => findUnresolvedTypeReference(child, nextScope, context));
};

const findDisallowedImportInNode = (
  node: TSNode,
  allowedPackages: readonly string[],
  ts: TypeScriptModule,
): string | undefined => {
  if (ts.isImportTypeNode(node)) {
    const specifier = readImportTypeSpecifier(node, ts);
    if (specifier && !isAllowedPackageSpecifier(specifier, allowedPackages)) return specifier;
  }
  return ts.forEachChild(node, (child) => findDisallowedImportInNode(child, allowedPackages, ts));
};

export const buildValidatedFallbackNode = (
  type: TSType,
  context: FallbackValidationContext & {
    readonly anchorNode: TSNode;
    readonly typeParamNames: ReadonlySet<string>;
    readonly valueParamNames: ReadonlySet<string>;
    readonly allowedPackages: readonly string[];
  },
): { ok: true; readonly value: TSTypeNode } | { ok: false; readonly message: string } => {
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
  const scope: FallbackScope = {
    types: context.typeParamNames,
    values: context.valueParamNames,
  };
  const unresolved = findUnresolvedTypeReference(fallback, scope, context);
  if (unresolved) {
    return {
      ok: false,
      message: `Unsupported unexpanded type reference in portable output: ${unresolved}`,
    };
  }
  const disallowed = findDisallowedImportInNode(fallback, context.allowedPackages, ts);
  if (disallowed) {
    return {
      ok: false,
      message: `Unsupported unexpanded import reference in portable output: ${disallowed}`,
    };
  }
  return { ok: true, value: fallback };
};
