import type { ClassMetadata } from '@zeltjs/decorator-metadata/inspect';
import { getTypeMetadata } from '@zeltjs/decorator-metadata/inspect';
import type { ObjectTypeDefinitionNode } from 'graphql';
import { Kind, parse } from 'graphql';
import type { GraphqlResolverClass } from '../../authoring/graphql.decorator';
import type { GraphqlRuntimeManifest } from '../../runtime/prebuilt/manifest.types';
import { addRuntimeBinding } from '../bindings/main';
import type { RootOperation } from './operation/main';
import { readRootOperation } from './operation/main';

type SchemaFirstRuntimeOptions = {
  readonly schemaSdl: string;
  readonly tsconfig?: string;
};

type SchemaFirstSdlIndex = {
  readonly queryFields: ReadonlySet<string>;
  readonly mutationFields: ReadonlySet<string>;
};

type RuntimeBindings = GraphqlRuntimeManifest['bindings'];

function toInspectableClass(cls: GraphqlResolverClass): new (...args: unknown[]) => object;
function toInspectableClass(cls: GraphqlResolverClass): unknown {
  return cls;
}

const collectFieldNames = (type: ObjectTypeDefinitionNode | undefined): ReadonlySet<string> =>
  new Set((type?.fields ?? []).map((field) => field.name.value));

const buildSdlIndex = (schemaSdl: string): SchemaFirstSdlIndex => {
  const document = parse(schemaSdl);
  const objectTypes = new Map<string, ObjectTypeDefinitionNode>();

  for (const definition of document.definitions) {
    if (definition.kind === Kind.OBJECT_TYPE_DEFINITION) {
      objectTypes.set(definition.name.value, definition);
    }
  }

  return {
    queryFields: collectFieldNames(objectTypes.get('Query')),
    mutationFields: collectFieldNames(objectTypes.get('Mutation')),
  };
};

/** @throws {Error} */
const requireRootField = (
  fields: ReadonlySet<string>,
  typeName: 'Query' | 'Mutation',
  fieldName: string,
): void => {
  if (fields.has(fieldName)) return;
  throw new Error(
    `Schema-first binding currently requires method name to match field name: ${typeName}.${fieldName}`,
  );
};

/** @throws {Error} */
const registerOperation = (
  bindings: RuntimeBindings,
  index: SchemaFirstSdlIndex,
  resolverName: string,
  methodName: string,
  operation: RootOperation,
): void => {
  const fieldName = operation.fieldName ?? methodName;
  const binding = { resolver: resolverName, method: methodName };
  const root = operation.kind === 'query' ? 'Query' : 'Mutation';
  requireRootField(root === 'Query' ? index.queryFields : index.mutationFields, root, fieldName);
  addRuntimeBinding(bindings, root, fieldName, binding);
};

/** @throws {Error} */
const requireRootBindings = (
  fields: ReadonlySet<string>,
  bindings: RuntimeBindings,
  typeName: 'Query' | 'Mutation',
): void => {
  const typeBindings = bindings[typeName] ?? {};
  for (const fieldName of fields) {
    if (Object.getOwnPropertyDescriptor(typeBindings, fieldName)) continue;
    throw new Error(`Schema-first resolver binding missing for ${typeName}.${fieldName}`);
  }
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const registerResolver = async (
  bindings: RuntimeBindings,
  index: SchemaFirstSdlIndex,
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
    registerOperation(bindings, index, resolver.name, method.name, operation);
  }
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const generateSchemaFirstGraphqlRuntimeForResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: SchemaFirstRuntimeOptions,
): Promise<GraphqlRuntimeManifest> => {
  const index = buildSdlIndex(options.schemaSdl);
  const bindings: RuntimeBindings = {};
  for (const resolver of resolvers) {
    await registerResolver(bindings, index, resolver, options);
  }
  requireRootBindings(index.queryFields, bindings, 'Query');
  requireRootBindings(index.mutationFields, bindings, 'Mutation');
  return {
    schemaSdl: options.schemaSdl,
    bindings,
  };
};
