import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { JsonSchema, SchemaAdapter } from './schema.types';

export type SchemaResolver = (modulePath: string) => Promise<Record<string, unknown>>;

// Bare specifiers (`valibot`, `@scope/pkg`) must reach `import()` untouched so
// Node's resolver can find them in node_modules. Only filesystem paths get
// converted to file:// URLs.
const toImportSpecifier = (modulePath: string): string => {
  if (modulePath.startsWith('file:')) return modulePath;
  if (isAbsolute(modulePath) || modulePath.startsWith('./') || modulePath.startsWith('../')) {
    return pathToFileURL(modulePath).href;
  }
  return modulePath;
};

/** @throws {Error} */
export const schemaResolverFor =
  (loadModule?: (path: string) => Promise<unknown>): SchemaResolver =>
  async (modulePath) => {
    const imported: unknown =
      loadModule && isAbsolute(modulePath)
        ? await loadModule(modulePath)
        : await import(toImportSpecifier(modulePath));
    if (typeof imported !== 'object' || imported === null) {
      throw new Error(`Module '${modulePath}' did not resolve to an object`);
    }
    const mod: Record<string, unknown> = { ...imported };
    return mod;
  };

/** @throws {Error} when the module cannot be imported or the export is missing */
export const resolveValidatedSchema = async (
  modulePath: string,
  exportName: string,
  adapter: SchemaAdapter,
  resolver: SchemaResolver = schemaResolverFor(),
): Promise<JsonSchema> => {
  const mod = await resolver(modulePath);
  const value = mod[exportName];
  if (value === undefined) {
    throw new Error(`Export '${exportName}' not found in module '${modulePath}'`);
  }
  return adapter.toJsonSchema(value);
};
