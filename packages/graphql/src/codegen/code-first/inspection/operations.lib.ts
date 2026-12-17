import { hasGraphqlArgsCall } from '../arguments/main';
import type { ModelMethod } from '../model/resolver.types';
import type { ModelTypeReader } from '../model/typescript/main';

type Method = import('typescript').MethodDeclaration;

const OPERATION_KINDS = [
  'query',
  'mutation',
  'resolveField',
  'relation',
  'resolveMultiField',
] as const;
type OperationKind = (typeof OPERATION_KINDS)[number];

const operationKind = (value: unknown): OperationKind | undefined =>
  OPERATION_KINDS.find((kind) => kind === value);

const decoration = (
  props: readonly object[],
): { readonly kind: OperationKind; readonly fieldName: unknown } | undefined => {
  for (const prop of props) {
    const kind = operationKind(Reflect.get(prop, 'kind'));
    if (kind) return { kind, fieldName: Reflect.get(prop, 'fieldName') };
  }
  return undefined;
};

// Runtime methods are looked up by their property key, so computed names and overloads map to
// the one implementation that runs; overload signatures carry no body.
const implementationOf = (
  method: import('typescript').Symbol,
  reader: ModelTypeReader,
): Method | undefined => {
  const methods = (method.declarations ?? []).filter(reader.ts.isMethodDeclaration);
  return methods.find((method) => method.body !== undefined) ?? methods[0];
};

/** The resolver's decorated methods, driven by the runtime metadata rather than the syntax. */
export const readOperations = (
  resolver: string,
  metadata: import('@zeltjs/decorator-metadata/inspect').ClassMetadata,
  classNode: import('typescript').ClassDeclaration,
  reader: ModelTypeReader,
): readonly ModelMethod[] => {
  const instance = reader.checker.getTypeAtLocation(classNode);
  return metadata.methods.flatMap(({ name, props }) => {
    // Symbol-keyed methods have no GraphQL field name to resolve.
    if (typeof name !== 'string') return [];
    const decorated = decoration(props);
    const method = reader.checker.getPropertyOfType(instance, name);
    if (!decorated || !method) return [];
    const declaration = implementationOf(method, reader);
    if (!declaration) return [];
    // Instance signatures carry type arguments substituted by the concrete resolver.
    const signature = reader.checker.isImplementationOfOverload(declaration)
      ? reader.checker.getSignatureFromDeclaration(declaration)
      : reader.checker.getTypeOfSymbol(method).getCallSignatures()[0];
    const { kind, fieldName } = decorated;
    const field = typeof fieldName === 'string' ? fieldName : name;
    return [
      {
        resolver,
        name,
        kind,
        fieldName: field,
        signature,
        declaration,
        hasArgs: hasGraphqlArgsCall(declaration, declaration.getSourceFile(), reader.ts),
      },
    ];
  });
};
