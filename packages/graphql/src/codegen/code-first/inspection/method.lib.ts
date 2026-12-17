import { extractGraphqlArgsRef } from '../arguments/main';
import type { ModelMethod, ModelResolverInput } from '../model/resolver.types';
import { getNamedTypeFromTsType, readOutput } from '../output/main';
import type { MethodTypeNames } from './method.types';
/** @throws {Error} */
export const getMethodTypeNames = (
  { declaration: node, name: methodName, signature }: ModelMethod,
  { checker, ts }: ModelResolverInput,
  model: boolean,
): MethodTypeNames | undefined => {
  const argsSchemaRef = extractGraphqlArgsRef(node, node.getSourceFile(), ts);
  if (model)
    return {
      argsSchemaRef,
      parentTypeName: undefined,
      returnTypeName: undefined,
      returnType: undefined,
    };

  if (!signature) return undefined;
  const tsReturnType = signature.getReturnType();
  const firstParam = signature.getParameters()[0];
  const result = readOutput(tsReturnType, { checker, ts });
  if (result.kind === 'rejected') throw new Error(`${methodName}: ${result.reason}`);
  return {
    argsSchemaRef,
    returnTypeName: getNamedTypeFromTsType(tsReturnType, checker, ts),
    parentTypeName: firstParam
      ? getNamedTypeFromTsType(checker.getTypeOfSymbol(firstParam), checker, ts)
      : undefined,
    returnType: result.value,
  };
};
