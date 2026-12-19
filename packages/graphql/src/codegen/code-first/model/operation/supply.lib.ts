import type { Result, TypeReader } from '../../../../read/main';
import { ok, rejected } from '../../../../read/main';
import { PICK_HINT, readPick } from '../selection/main';
import { withoutNullish } from '../typescript/main';

type Type = import('typescript').Type;

const NOT_A_SUPPLY = 'provider result must be Pick<Model, keys>';

const pickedKeys = (type: Type, model: Type, reader: TypeReader): Result<readonly string[]> => {
  const pick = readPick(type, reader);
  if (pick.kind === 'rejected') return pick;
  if (pick.kind === 'absent') return rejected(`${NOT_A_SUPPLY}. ${PICK_HINT}`);
  if (pick.value.model !== model) return rejected(NOT_A_SUPPLY);
  return ok(pick.value.keys);
};

// A missing row must fail resolution. Only the query or relation can return a null reference.
export const readSupply = (
  value: Type,
  model: Type,
  reader: TypeReader,
): Result<readonly string[]> => {
  const split = withoutNullish(value, reader);
  if (split.nullable)
    return rejected('provider result cannot be null; throw when a requested id has no data');
  if (split.undefinable) return rejected(NOT_A_SUPPLY);
  return pickedKeys(split.type, model, reader);
};
