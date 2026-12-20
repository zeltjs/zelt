import type { MethodInfo } from '@zeltjs/decorator-metadata/inspect';
import { readOperationDecorator } from '../../../authoring/graphql.decorator';

export type RootOperation = {
  readonly kind: 'query' | 'mutation';
  readonly fieldName: string;
};

/** @throws {Error} */
export const readRootOperation = (method: MethodInfo): RootOperation | undefined => {
  if (typeof method.name !== 'string') return undefined;
  const operation = readOperationDecorator(method.name, method.props);
  if (!operation) return undefined;
  const { kind, fieldName } = operation;
  if (kind !== 'query' && kind !== 'mutation') {
    const decorator = kind.charAt(0).toUpperCase() + kind.slice(1);
    throw new Error(`Schema-first does not support @${decorator}()`);
  }
  return { kind, fieldName };
};
