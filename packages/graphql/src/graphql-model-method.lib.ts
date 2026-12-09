import type { getClassMetadata } from '@zeltjs/decorator-metadata/inspect';
import type { ModelTypeReader } from './graphql-model-checker.lib';
import { awaited } from './graphql-model-checker.lib';

type Class = import('typescript').ClassDeclaration;
type Method = import('typescript').MethodDeclaration;
type Signature = import('typescript').Signature;
type Symbol = import('typescript').Symbol;

export type RuntimeResolverMetadata = NonNullable<ReturnType<typeof getClassMetadata>>;

export type ModelResolverInput = {
  readonly resolver: string;
  readonly metadata: RuntimeResolverMetadata;
  readonly classNode: Class;
  readonly checker: import('typescript').TypeChecker;
  readonly ts: typeof import('typescript');
};

const OPERATION_KINDS = [
  'query',
  'mutation',
  'resolveField',
  'relation',
  'resolveMultiField',
] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];

export type ResolverMethodSignature = {
  readonly classNode: Class;
  readonly declaration: Method;
  readonly signature: Signature;
};

export type ModelMethod = ResolverMethodSignature & {
  readonly resolver: string;
  readonly name: string;
  readonly kind: OperationKind;
  readonly fieldName: string;
};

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

const readMethodSignature = (
  declaration: Method,
  property: Symbol,
  classNode: Class,
  reader: ModelTypeReader,
): Signature | undefined => {
  const { checker, ts } = reader;
  if (declaration.parent !== classNode) {
    const type = checker.getTypeOfSymbolAtLocation(property, classNode);
    const inherited = checker.getSignaturesOfType(type, ts.SignatureKind.Call).at(-1);
    if (inherited) return inherited;
  }
  return checker.getSignatureFromDeclaration(declaration);
};

export const readMethodReturnType = (method: ResolverMethodSignature, reader: ModelTypeReader) =>
  awaited(reader.checker.getReturnTypeOfSignature(method.signature), reader);

export const readFirstParameterType = (
  method: ResolverMethodSignature,
  reader: ModelTypeReader,
) => {
  const [parameter] = method.signature.parameters;
  return parameter
    ? reader.checker.getTypeOfSymbolAtLocation(parameter, method.classNode)
    : undefined;
};

// Runtime methods are looked up by their property key, so computed names and overloads map to
// the one implementation that runs; overload signatures carry no body.
export const findImplementationMethod = (
  classNode: Class,
  name: string,
  reader: ModelTypeReader,
): ResolverMethodSignature | undefined => {
  const instance = reader.checker.getTypeAtLocation(classNode);
  const property = reader.checker.getPropertyOfType(instance, name);
  if (!property) return undefined;
  const methods = (property.declarations ?? []).filter(reader.ts.isMethodDeclaration);
  const declaration = methods.find((method) => method.body !== undefined) ?? methods[0];
  if (!declaration) return undefined;
  const signature = readMethodSignature(declaration, property, classNode, reader);
  return signature ? { classNode, declaration, signature } : undefined;
};

/**
 * The resolver's decorated methods, driven by the runtime metadata rather than the syntax.
 * @throws {Error}
 */
export const readModelMethods = (
  input: ModelResolverInput,
  reader: ModelTypeReader,
): readonly ModelMethod[] => {
  return input.metadata.methods.flatMap(({ name, props }) => {
    // Symbol-keyed methods have no GraphQL field name to resolve.
    if (typeof name !== 'string') return [];
    const decorated = decoration(props);
    if (!decorated) return [];
    const method = findImplementationMethod(input.classNode, name, reader);
    if (!method) {
      throw new Error(`Cannot locate method declaration ${input.resolver}.${name}`);
    }
    const { kind, fieldName } = decorated;
    const field = typeof fieldName === 'string' ? fieldName : name;
    return [{ resolver: input.resolver, name, kind, fieldName: field, ...method }];
  });
};
