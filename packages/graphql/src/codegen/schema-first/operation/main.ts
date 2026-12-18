import type { MethodInfo } from '@zeltjs/decorator-metadata/inspect';

export type RootOperation = {
  readonly kind: 'query' | 'mutation';
  readonly fieldName?: string;
};

/** @throws {Error} */
const rejectModelOperation = (kind: unknown): void => {
  if (kind === 'isTypeOf') throw new Error('Schema-first does not support @IsTypeOf()');
  if (kind === 'relation') throw new Error('Schema-first does not support @Relation()');
  if (kind === 'resolveMultiField')
    throw new Error('Schema-first does not support @ResolveMultiField()');
};

/** @throws {Error} */
export const readRootOperation = (method: MethodInfo): RootOperation | undefined => {
  let operation: RootOperation | undefined;
  for (const prop of method.props) {
    const kind: unknown = Reflect.get(prop, 'kind');
    rejectModelOperation(kind);
    if (!operation && (kind === 'query' || kind === 'mutation')) {
      const fieldName: unknown = Reflect.get(prop, 'fieldName');
      operation = { kind, ...(typeof fieldName === 'string' ? { fieldName } : {}) };
    }
  }
  return operation;
};
