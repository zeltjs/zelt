import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ValueReference } from '@zeltjs/decorator-metadata/inspect';

import { createJiti } from 'jiti';
import type { JsonSchema, SchemaAdapter } from './schema.types';

export type SchemaResolver = (modulePath: string) => Promise<Record<string, unknown>>;

const moduleUrl = (reference: ValueReference): string =>
  reference.kind === 'local'
    ? pathToFileURL(reference.filePath).href
    : createJiti(reference.importer).esmResolve(reference.specifier);

// Existing loaders take bare package names and absolute filesystem paths.
const loaderPath = (reference: ValueReference): string => {
  if (reference.kind === 'local') return reference.filePath;
  if (!reference.specifier.startsWith('.')) return reference.specifier;
  return fileURLToPath(moduleUrl(reference));
};

/** @throws {Error} */
const defaultResolver: SchemaResolver = async (modulePath) => {
  const imported: unknown = await import(modulePath);
  if (typeof imported !== 'object' || imported === null) {
    throw new Error(`Module '${modulePath}' did not resolve to an object`);
  }
  const mod: Record<string, unknown> = { ...imported };
  return mod;
};

/** @throws {Error} when the module cannot be imported or the export is missing */
export const resolveValidatedSchema = async (
  reference: ValueReference,
  adapter: SchemaAdapter,
  resolver?: SchemaResolver,
): Promise<JsonSchema> => {
  const modulePath = resolver ? loaderPath(reference) : moduleUrl(reference);
  const { exportName } = reference;
  const mod = await (resolver ?? defaultResolver)(modulePath);
  const value = mod[exportName];
  if (value === undefined) {
    throw new Error(`Export '${exportName}' not found in module '${modulePath}'`);
  }
  return adapter.toJsonSchema(value);
};
