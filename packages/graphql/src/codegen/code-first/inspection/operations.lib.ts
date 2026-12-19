import type { OperationKind } from '../../../authoring/graphql.decorator';
import { readOperationDecorator } from '../../../authoring/graphql.decorator';
import { readTypeCheck } from '../../../authoring/is-type-of/main';
import type { TypeReader } from '../../../read/main';
import type { Invocation } from '../../../runtime/invocation/main';
import { isPublicName } from '../../../runtime/names/main';
import { hasGraphqlArgsCall } from '../arguments/main';
import { awaited, isPromiseLike } from '../model/typescript/main';
import type { ModelMethod, RootMethod, TypeCheckBinding } from '../resolver.types';

type Method = import('typescript').MethodDeclaration;

const implementationOf = (
  method: import('typescript').Symbol,
  reader: TypeReader,
): Method | undefined => {
  const methods = (method.declarations ?? []).filter(reader.ts.isMethodDeclaration);
  return methods.find((method) => method.body !== undefined) ?? methods[0];
};

/** @throws {Error} */
const operationSignature = (
  method: import('typescript').Symbol,
  declaration: Method,
  kind: OperationKind,
  reader: TypeReader,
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
  reader: TypeReader,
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
  reader: TypeReader,
): NonNullable<Invocation['resultMode']> => {
  if (declared === returned) return 'sync';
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

const isRoot = (kind: OperationKind) => kind === 'query' || kind === 'mutation';

/** @throws {Error} */
const validateFieldName = (kind: OperationKind, field: string, method: string): void => {
  if (kind !== 'resolveMultiField' && !isPublicName(field))
    throw new Error(`${method}: invalid GraphQL field name ${field}`);
};

/** @throws {Error} */
export const readOperations = (
  resolver: string,
  metadata: import('@zeltjs/decorator-metadata/inspect').ClassMetadata,
  classNode: import('typescript').ClassDeclaration,
  reader: TypeReader,
) => {
  const typeChecks: TypeCheckBinding[] = [];
  const instance = reader.checker.getTypeAtLocation(classNode);
  const roots: RootMethod[] = [];
  const modelMethods: ModelMethod[] = [];
  metadata.methods.forEach(({ name, props }) => {
    // Symbol-keyed methods have no GraphQL field name to resolve.
    if (typeof name !== 'string') return;
    const decorated = readOperationDecorator(name, props);
    if (!decorated) return;
    const { kind, fieldName: field } = decorated;
    const { mode, ...inspected } = inspectMethod(instance, name, kind, reader);
    const invocation = { resolver, method: name, resultMode: mode };
    if (kind === 'isTypeOf') {
      const result = readTypeCheck(inspected, reader);
      if (result.kind === 'rejected') throw new Error(`${resolver}.${name}: ${result.reason}`);
      typeChecks.push({ target: result.value, invocation });
      return;
    }
    validateFieldName(kind, field, `${resolver}.${name}`);
    const method = { resolver, name, fieldName: field, ...inspected, invocation };
    if (isRoot(kind)) {
      roots.push({ ...method, kind });
      return;
    }
    const node = inspected.declaration;
    modelMethods.push({
      ...method,
      kind,
      hasArgs: hasGraphqlArgsCall(node, node.getSourceFile(), reader.ts),
    });
  });
  return { roots, modelMethods, typeChecks };
};
