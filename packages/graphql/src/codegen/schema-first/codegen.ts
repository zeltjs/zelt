import type { ClassMetadata } from '@zeltjs/decorator-metadata/inspect';
import { getTypeMetadata } from '@zeltjs/decorator-metadata/inspect';
import type { GraphqlResolverClass } from '../../authoring/graphql.decorator';
import type { GraphqlRuntimeManifest } from '../../runtime/prebuilt/manifest.types';
import { validateRootBindings } from '../../runtime/root-operations/main';
import { addRuntimeBinding } from '../bindings/main';
import type { RootOperation } from './operation/main';
import { readRootOperation, readSchemaFirstSchema } from './operation/main';

type SchemaFirstRuntimeOptions = {
  readonly schemaSdl: string;
  readonly tsconfig?: string;
};

type RuntimeBindings = GraphqlRuntimeManifest['bindings'];

function toInspectableClass(cls: GraphqlResolverClass): new (...args: unknown[]) => object;
function toInspectableClass(cls: GraphqlResolverClass): unknown {
  return cls;
}

/** @throws {Error} */
const registerOperation = (
  bindings: RuntimeBindings,
  resolverName: string,
  methodName: string,
  operation: RootOperation,
): void => {
  const { fieldName } = operation;
  const binding = { resolver: resolverName, method: methodName };
  const root = operation.kind === 'query' ? 'Query' : 'Mutation';
  addRuntimeBinding(bindings, root, fieldName, binding);
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const registerResolver = async (
  bindings: RuntimeBindings,
  resolver: GraphqlResolverClass,
  options: SchemaFirstRuntimeOptions,
): Promise<void> => {
  const metadataResult = await getTypeMetadata(toInspectableClass(resolver), {
    expandStrategy: 'always',
    ...(options.tsconfig !== undefined && { tsconfig: options.tsconfig }),
  });
  if (metadataResult.isErr()) {
    throw new Error(
      `Failed to inspect GraphQL resolver ${resolver.name}: ${metadataResult.error.message}`,
    );
  }

  const metadata: ClassMetadata = metadataResult.value;
  for (const method of metadata.methods) {
    if (typeof method.name !== 'string') continue;
    const operation = readRootOperation(method);
    if (!operation) continue;
    registerOperation(bindings, resolver.name, method.name, operation);
  }
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const generateSchemaFirstGraphqlRuntimeForResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: SchemaFirstRuntimeOptions,
): Promise<GraphqlRuntimeManifest> => {
  const schema = readSchemaFirstSchema(options.schemaSdl);
  const bindings: RuntimeBindings = {};
  for (const resolver of resolvers) {
    await registerResolver(bindings, resolver, options);
  }
  validateRootBindings(schema, { bindings }, 'Schema-first');
  return {
    schemaSdl: options.schemaSdl,
    bindings,
  };
};
