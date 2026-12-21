import { isAbsolute, resolve } from 'node:path';

export const DEFAULT_ALLOWED_EXTERNAL_PACKAGES: readonly string[] = ['hono'];

export type PortableImportCheckError =
  | { kind: 'local_reference_leaked'; readonly reference: string }
  | { kind: 'external_reference_leaked'; readonly reference: string };

export type PortableImportCheckResult =
  | { ok: true; value: undefined }
  | { ok: false; readonly error: PortableImportCheckError };

const HONO_DIST_TYPES_SEGMENT = '/hono/dist/types/';
const NODE_MODULES_SEGMENT = '/node_modules/';
const DECLARATION_EXTENSION_PATTERN = /(?:\.d\.[cm]?ts|\.[cm]?tsx?)$/;
const IMPORT_TYPE_PATTERN = /import\(\s*(['"])([^'"]+)\1\s*\)/g;
const IMPORT_MEMBER_PATTERN = /import\(\s*(['"])([^'"]+)\1\s*\)\.([A-Za-z_$][\w$]*)/g;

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

export const normalizePathSeparators = (pathText: string): string =>
  pathText.replace(/\\+/g, '/').replace(/\/+/g, '/');

export const isWindowsAbsolutePath = (pathText: string): boolean =>
  /^[A-Za-z]:[\\/]/.test(pathText);

export const normalizeAbsolutePath = (pathText: string): string => {
  const absolutePath = isWindowsAbsolutePath(pathText) ? pathText : resolve(pathText);
  return normalizePathSeparators(absolutePath);
};

export const normalizeProjectRoot = (projectRoot: string): string => {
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

const resolveHonoDistSpecifier = (normalizedPath: string): string | undefined => {
  const segmentIndex = normalizedPath.lastIndexOf(HONO_DIST_TYPES_SEGMENT);
  if (segmentIndex === -1) return undefined;

  const subpath = normalizedPath
    .slice(segmentIndex + HONO_DIST_TYPES_SEGMENT.length)
    .replace(DECLARATION_EXTENSION_PATTERN, '')
    .replace(/\/index$/, '');

  if (subpath === '' || subpath === 'hono') return 'hono';
  return `hono/${subpath}`;
};

const extractNodeModulesPackageName = (normalizedPath: string): string | undefined => {
  const segmentIndex = normalizedPath.lastIndexOf(NODE_MODULES_SEGMENT);
  if (segmentIndex === -1) return undefined;

  const parts = normalizedPath.slice(segmentIndex + NODE_MODULES_SEGMENT.length).split('/');
  const first = parts[0];
  if (!first) return undefined;
  if (first.startsWith('@')) {
    const second = parts[1];
    return second ? `${first}/${second}` : undefined;
  }
  return first;
};

export const resolveAllowedModuleSpecifier = (
  modulePath: string,
  allowedPackages: readonly string[] = DEFAULT_ALLOWED_EXTERNAL_PACKAGES,
): string | undefined => {
  const normalized = normalizePathSeparators(modulePath);
  if (isAllowedPackageSpecifier(normalized, allowedPackages)) return normalized;

  const honoSpecifier = resolveHonoDistSpecifier(normalized);
  if (honoSpecifier && isAllowedPackageSpecifier(honoSpecifier, allowedPackages)) {
    return honoSpecifier;
  }

  const pkgName = extractNodeModulesPackageName(normalized);
  if (pkgName && isAllowedPackageSpecifier(pkgName, allowedPackages)) {
    return pkgName;
  }

  return undefined;
};

export const normalizeExternalImportReferences = (
  source: string,
  allowedPackages: readonly string[] = DEFAULT_ALLOWED_EXTERNAL_PACKAGES,
): string =>
  source.replace(
    IMPORT_MEMBER_PATTERN,
    (matched: string, _quote: string, modulePath: string, exportName: string) => {
      const allowed = resolveAllowedModuleSpecifier(modulePath, allowedPackages);
      if (!allowed) return matched;
      return `import('${allowed}').${exportName}`;
    },
  );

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
  if (isRelativeSpecifier(specifier)) {
    return { kind: 'local_reference_leaked', reference: specifier };
  }
  if (isLocalProjectPath(specifier, normalizedProjectRoot)) {
    return { kind: 'local_reference_leaked', reference: specifier };
  }
  if (!isAllowedPackageSpecifier(specifier, allowedPackages)) {
    return { kind: 'external_reference_leaked', reference: specifier };
  }
  return undefined;
};

export const assertPortableImportsOnly = (
  source: string,
  projectRoot: string,
  allowedPackages: readonly string[] = DEFAULT_ALLOWED_EXTERNAL_PACKAGES,
): PortableImportCheckResult => {
  const normalizedSource = normalizePathSeparators(source);
  const normalizedProjectRoot = normalizeProjectRoot(projectRoot);

  for (const match of normalizedSource.matchAll(IMPORT_TYPE_PATTERN)) {
    const specifier = match[2];
    if (!specifier) continue;
    const error = classifyLeakedSpecifier(specifier, normalizedProjectRoot, allowedPackages);
    if (error) return { ok: false, error };
  }

  if (normalizedSource.includes(normalizedProjectRoot)) {
    return { ok: false, error: { kind: 'local_reference_leaked', reference: projectRoot } };
  }

  return { ok: true, value: undefined };
};
