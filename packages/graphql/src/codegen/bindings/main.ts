import type {
  GeneratedGraphqlBinding,
  GraphqlRuntimeManifest,
} from '../../runtime/prebuilt/manifest.types';

type RuntimeBindings = GraphqlRuntimeManifest['bindings'];
/** @throws {Error} */
export const addRuntimeBinding = (
  bindings: RuntimeBindings,
  typeName: string,
  fieldName: string,
  binding: GeneratedGraphqlBinding,
): void => {
  const typeBindings = Object.getOwnPropertyDescriptor(bindings, typeName)
    ? (bindings[typeName] ?? {})
    : {};
  const existing = Object.getOwnPropertyDescriptor(typeBindings, fieldName)
    ? typeBindings[fieldName]
    : undefined;
  if (existing && (existing.resolver !== binding.resolver || existing.method !== binding.method)) {
    throw new Error(`Duplicate GraphQL runtime binding: ${typeName}.${fieldName}`);
  }
  bindings[typeName] = { ...typeBindings, [fieldName]: binding };
};

/** Narrows metadata to the operation kinds the direct value pipeline executes. */
export const readDirectOperationKind = (
  kind: unknown,
): 'query' | 'mutation' | 'resolveField' | undefined => {
  if (kind === 'query' || kind === 'mutation' || kind === 'resolveField') return kind;
  return undefined;
};
