import type { OperationKind } from '../../../authoring/graphql.decorator';
import { readTypeCheck } from '../../../authoring/is-type-of/main';
import { isPublicName } from '../../../runtime/names/main';
import type { InspectedClass } from '../../inspection/main';
import { hasGraphqlArgsCall } from '../arguments/main';
import type { ModelMethod, RootMethod, TypeCheckBinding } from '../resolver.types';

const isRoot = (kind: OperationKind) => kind === 'query' || kind === 'mutation';

/** @throws {Error} */
const validateFieldName = (kind: OperationKind, field: string, method: string): void => {
  if (kind !== 'resolveMultiField' && !isPublicName(field))
    throw new Error(`${method}: invalid GraphQL field name ${field}`);
};

/** @throws {Error} */
export const readOperations = (reader: InspectedClass) => {
  const { resolver, metadata, classNode, checker, ts, methods } = reader;
  const typeChecks: TypeCheckBinding[] = [];
  const roots: RootMethod[] = [];
  const modelMethods: ModelMethod[] = [];
  for (const method of methods) {
    const { kind, invocation, name, fieldName } = method;
    if (kind === 'isTypeOf') {
      const result = readTypeCheck(method, reader);
      if (result.kind === 'rejected') throw new Error(`${resolver}.${name}: ${result.reason}`);
      typeChecks.push({ target: result.value, invocation });
      continue;
    }
    validateFieldName(kind, fieldName, `${resolver}.${name}`);
    if (isRoot(kind)) {
      roots.push({ ...method, kind });
      continue;
    }
    const node = method.declaration;
    modelMethods.push({
      ...method,
      kind,
      hasArgs: hasGraphqlArgsCall(node, node.getSourceFile(), reader.ts),
    });
  }
  return { resolver, metadata, classNode, checker, ts, roots, modelMethods, typeChecks };
};
