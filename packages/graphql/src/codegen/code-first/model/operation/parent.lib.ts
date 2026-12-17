import type { ModelMethod } from '../resolver.types';
import type { PickRef } from '../selection/main';
import { readPick } from '../selection/main';
import type { ModelTypeReader } from '../typescript/main';
import { arrayElement } from '../typescript/main';
import type { Read } from '../typescript/read.types';
import { absent, ok, rejected } from '../typescript/read.types';

type Method = import('typescript').MethodDeclaration;

/** The parent a field method receives: `Pick<Model, keys>`, or a readonly array of it in batch. */
export type Parent = { readonly ref: PickRef; readonly batch: boolean };

/** Parameters after the first are not GraphQL inputs, so they must be omittable. */
export const hasOnlyOptionalParameters = (method: Method, from: number): boolean =>
  method.parameters
    .slice(from)
    .every((parameter) => parameter.initializer !== undefined || parameter.questionToken);

// The parent is the only input of a field method; GraphQL arguments are not part of the contract.
const parameterProblem = (method: ModelMethod): string | undefined => {
  if (method.hasArgs) return 'args() is not supported on model field methods';
  return hasOnlyOptionalParameters(method.declaration, 1)
    ? undefined
    : 'additional parameters require defaults';
};

export const parentType = (method: ModelMethod, reader: ModelTypeReader) => {
  const parameter = method.signature?.getParameters()[0];
  return parameter ? reader.checker.getTypeOfSymbol(parameter) : undefined;
};

export const readParent = (method: ModelMethod, reader: ModelTypeReader): Read<Parent> => {
  const type = parentType(method, reader);
  if (!type) return absent;
  const element = arrayElement(type, reader);
  const pick = readPick(element ?? type, reader);
  if (pick.kind !== 'ok') return pick;
  const problem = parameterProblem(method);
  if (problem) return rejected(problem);
  if (element && !pick.value.keys.includes('id')) return rejected('batch parent Pick requires id');
  return ok({ ref: pick.value, batch: element !== undefined });
};
