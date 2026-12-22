import { isAbsolute, resolve } from 'node:path';

type TypeScriptModule = typeof import('typescript');
type TSImportTypeNode = import('typescript').ImportTypeNode;
type TSNode = import('typescript').Node;

export const DEFAULT_ALLOWED_EXTERNAL_PACKAGES: readonly string[] = ['hono'];

export const DEFAULT_HONO_PUBLIC_SPECIFIERS: readonly string[] = [
  'hono',
  'hono/types',
  'hono/utils/types',
  'hono/utils/http-status',
];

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

export const collectModuleSpecifiers = (root: TSNode, ts: TypeScriptModule): string[] => {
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
