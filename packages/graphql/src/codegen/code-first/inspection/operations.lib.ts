import { hasGraphqlArgsCall } from '../arguments/main';
import type { ModelMethod, TypeCheckBinding } from '../model/resolver.types';
import type { ModelTypeReader } from '../model/typescript/main';
import { awaited, isPromiseLike } from '../model/typescript/main';
import { isPublicName } from '../names/main';
import { readTypeCheck } from './type-check.lib';

type Method = import('typescript').MethodDeclaration;

const OPERATION_KINDS = ['isTypeOf', 'query', 'mutation', 'relation', 'resolveMultiField'] as const;
type OperationKind = (typeof OPERATION_KINDS)[number];

const operationKind = (value: unknown): OperationKind | undefined =>
  OPERATION_KINDS.find((kind) => kind === value);

/** @throws {Error} */
const decoration = (
  props: readonly object[],
): { readonly kind: OperationKind; readonly fieldName: unknown } | undefined => {
  const operations = props.flatMap((prop) => {
    const kind = operationKind(Reflect.get(prop, 'kind'));
    const fieldName: unknown = Reflect.get(prop, 'fieldName');
    return kind ? [{ kind, fieldName }] : [];
  });
  if (operations.length > 1)
    throw new Error('Only one GraphQL operation decorator is allowed per method');
  return operations[0];
};

const implementationOf = (
  method: import('typescript').Symbol,
  reader: ModelTypeReader,
): Method | undefined => {
  const methods = (method.declarations ?? []).filter(reader.ts.isMethodDeclaration);
  return methods.find((method) => method.body !== undefined) ?? methods[0];
};

/** @throws {Error} */
const operationSignature = (
  method: import('typescript').Symbol,
  declaration: Method,
  kind: OperationKind,
  reader: ModelTypeReader,
) => {
  if (reader.checker.isImplementationOfOverload(declaration)) {
    const decorator = kind[0]?.toUpperCase() + kind.slice(1);
    throw new Error(`overloaded @${decorator} methods are not supported: ${method.name}`);
  }
  return reader.checker.getTypeOfSymbol(method).getCallSignatures()[0];
};

/** @throws {Error} */
const inspectMethod = (
  instance: import('typescript').Type,
  name: string,
  kind: OperationKind,
  reader: ModelTypeReader,
) => {
  const method = reader.checker.getPropertyOfType(instance, name);
  const declaration = method && implementationOf(method, reader);
  if (!method || !declaration) throw new Error(`Cannot inspect GraphQL method ${name}`);
  const signature = operationSignature(method, declaration, kind, reader);
  if (!signature) throw new Error(`Cannot read GraphQL signature for ${name}`);
  const declared = signature.getReturnType();
  const returnType = awaited(declared, reader);
  const mode = resultMode(declared, returnType, reader);
  return { declaration, signature, returnType, mode };
};

const resultMode = (
  declared: import('typescript').Type,
  returned: import('typescript').Type,
  reader: ModelTypeReader,
): 'async' | 'mixed' | undefined => {
  if (declared === returned) return undefined;
  const { Null, Undefined } = reader.ts.TypeFlags;
  if (
    declared.isUnion() &&
    declared.types.some(
      (type) => !(type.flags & (Null | Undefined)) && !isPromiseLike(type, reader),
    )
  )
    return 'mixed';
  return 'async';
};

const invocationOf = (
  resolver: string,
  method: string,
  resultMode: 'async' | 'mixed' | undefined,
) => (resultMode ? { resolver, method, resultMode } : { resolver, method });

const operationName = (fieldName: unknown, method: string): string =>
  typeof fieldName === 'string' ? fieldName : method;

/** @throws {Error} */
export const readOperations = (
  resolver: string,
  metadata: import('@zeltjs/decorator-metadata/inspect').ClassMetadata,
  classNode: import('typescript').ClassDeclaration,
  reader: ModelTypeReader,
) => {
  const typeChecks: TypeCheckBinding[] = [];
  const instance = reader.checker.getTypeAtLocation(classNode);
  const methods = metadata.methods.flatMap(({ name, props }): ModelMethod[] => {
    // Symbol-keyed methods have no GraphQL field name to resolve.
    if (typeof name !== 'string') return [];
    const decorated = decoration(props);
    if (!decorated) return [];
    const { kind, fieldName } = decorated;
    const { mode, ...inspected } = inspectMethod(instance, name, kind, reader);
    const invocation = invocationOf(resolver, name, mode);
    if (kind === 'isTypeOf') {
      const result = readTypeCheck(inspected, reader);
      if (result.kind === 'rejected') throw new Error(`${resolver}.${name}: ${result.reason}`);
      typeChecks.push({ target: result.value, invocation });
      return [];
    }
    const field = operationName(fieldName, name);
    if (kind !== 'resolveMultiField' && !isPublicName(field))
      throw new Error(`${resolver}.${name}: invalid GraphQL field name ${field}`);
    return [
      {
        resolver,
        name,
        kind,
        fieldName: field,
        ...inspected,
        invocation,
        hasArgs: hasGraphqlArgsCall(
          inspected.declaration,
          inspected.declaration.getSourceFile(),
          reader.ts,
        ),
      },
    ];
  });
  return { methods, typeChecks };
};
