import type { Read, TypeReader } from '../../../../read/main';
import { absent, ok, rejected } from '../../../../read/main';
import { hasOnlyOptionalParameters, positionalParameters } from '../../inspection/parameters/main';
import type { ModelMethod } from '../../resolver.types';
import type { PickRef } from '../selection/main';
import { readPick } from '../selection/main';
import { arrayElement } from '../typescript/main';

/** The parent a field method receives: `Pick<Model, keys>`, or a readonly array of it in batch. */
export type Parent = { readonly ref: PickRef; readonly batch: boolean };

// The parent is the only input of a field method; GraphQL arguments are not part of the contract.
const parameterProblem = (method: ModelMethod): string | undefined => {
  if (method.hasArgs) return 'args() is not supported on model field methods';
  if (positionalParameters(method)[0]?.dotDotDotToken)
    return 'a model parent cannot be a rest parameter';
  return hasOnlyOptionalParameters(method, 1)
    ? undefined
    : 'additional parameters require defaults';
};

export const parentType = (method: ModelMethod, reader: TypeReader) => {
  const parameter = method.signature.getParameters()[0];
  return parameter ? reader.checker.getTypeOfSymbol(parameter) : undefined;
};

export const readParent = (method: ModelMethod, reader: TypeReader): Read<Parent> => {
  const type = parentType(method, reader);
  if (!type) return absent;
  const element = arrayElement(type, reader);
  const pick = readPick(element ?? type, reader);
  if (pick.kind !== 'ok') return pick;
  const problem = parameterProblem(method);
  if (problem) return rejected(problem);
  return ok({ ref: pick.value, batch: element !== undefined });
};
