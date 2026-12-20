import type { OperationKind } from '../../authoring/graphql.decorator';
import { readOperationDecorator } from '../../authoring/graphql.decorator';
import type { TypeReader } from '../../read/main';
import { awaited, isPromiseLike } from '../../read/main';
import type { Invocation } from '../../runtime/invocation/main';

type Method = import('typescript').MethodDeclaration;

const implementationOf = (
  method: import('typescript').Symbol,
  reader: TypeReader,
): Method | undefined => {
  const methods = (method.declarations ?? []).filter(reader.ts.isMethodDeclaration);
  return methods.find((method) => method.body !== undefined) ?? methods[0];
};

/** @throws {Error} */
const sameReturnContract = (
  left: import('typescript').Type,
  right: import('typescript').Type,
  reader: TypeReader,
): boolean => {
  const leftMode = resultMode(left, awaited(left, reader), reader);
  const rightMode = resultMode(right, awaited(right, reader), reader);
  return (
    leftMode === rightMode &&
    reader.checker.isTypeAssignableTo(left, right) &&
    reader.checker.isTypeAssignableTo(right, left)
  );
};

/** @throws {Error} */
const operationSignature = (
  method: import('typescript').Symbol,
  declaration: Method,
  kind: OperationKind,
  reader: TypeReader,
) => {
  const signatures = reader.checker.getTypeOfSymbol(method).getCallSignatures();
  const first = signatures[0];
  if (
    reader.checker.isImplementationOfOverload(declaration) &&
    first &&
    signatures
      .slice(1)
      .some(
        (signature) =>
          !sameReturnContract(signature.getReturnType(), first.getReturnType(), reader),
      )
  ) {
    const decorator = kind[0]?.toUpperCase() + kind.slice(1);
    throw new Error(`ambiguous return types for overloaded @${decorator} method: ${method.name}`);
  }
  return first;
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

/** @throws {Error} */
const resultMode = (
  declared: import('typescript').Type,
  returned: import('typescript').Type,
  reader: TypeReader,
): NonNullable<Invocation['resultMode']> => {
  if (declared === returned) return 'sync';
  if (!declared.isUnion()) return 'async';
  const members = reader.checker.getNonNullableType(declared);
  if (!members.isUnion()) return 'async';
  const asynchronous = members.types.filter((member) => isPromiseLike(member, reader));
  if (asynchronous.length === members.types.length) return 'async';
  // Reading then to distinguish a lazy result from data could invoke an unselected getter.
  const promise = reader.checker.resolveName(
    'Promise',
    undefined,
    reader.ts.SymbolFlags.Type,
    false,
  );
  if (asynchronous.some((member) => member.getSymbol() !== promise)) {
    throw new Error(
      'A mixed resolver result must use Promise instead of PromiseLike, or always return PromiseLike',
    );
  }
  return 'mixed';
};

/** @throws {Error} */
export const inspectMethods = (
  resolver: string,
  metadata: import('@zeltjs/decorator-metadata/inspect').ClassMetadata,
  classNode: import('typescript').ClassDeclaration,
  reader: TypeReader,
) => {
  const instance = reader.checker.getTypeAtLocation(classNode);
  return metadata.methods.flatMap(({ name, props }) => {
    // Symbol-keyed methods have no GraphQL field name to resolve.
    if (typeof name !== 'string') return [];
    const decorated = readOperationDecorator(name, props);
    if (!decorated) return [];
    const { kind, fieldName: field } = decorated;
    const { mode, ...inspected } = inspectMethod(instance, name, kind, reader);
    const invocation = { resolver, method: name, resultMode: mode };
    return [{ resolver, name, kind, fieldName: field, ...inspected, invocation }];
  });
};
