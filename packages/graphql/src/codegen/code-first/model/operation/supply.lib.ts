import { PICK_HINT, readPick } from '../selection/main';
import type { ModelTypeReader } from '../typescript/main';
import { withoutNullish } from '../typescript/main';
import type { Result } from '../typescript/read.types';
import { ok, rejected } from '../typescript/read.types';

type Type = import('typescript').Type;

const NOT_A_SUPPLY = 'provider result must be Pick<Model, keys>';

const pickedKeys = (
  type: Type,
  model: Type,
  reader: ModelTypeReader,
): Result<readonly string[]> => {
  const pick = readPick(type, reader);
  if (pick.kind === 'rejected') return pick;
  if (pick.kind === 'absent') return rejected(`${NOT_A_SUPPLY}. ${PICK_HINT}`);
  if (pick.value.model !== model) return rejected(NOT_A_SUPPLY);
  if (!pick.value.keys.some((key) => key !== 'id'))
    return rejected('provider must supply at least one field other than id');
  return ok(pick.value.keys);
};

// A missing row must fail resolution. Only the query or relation can return a null reference.
export const readSupply = (
  value: Type,
  model: Type,
  reader: ModelTypeReader,
): Result<readonly string[]> => {
  const split = withoutNullish(value, reader);
  if (split.nullable)
    return rejected('provider result cannot be null; throw when a requested id has no data');
  if (split.undefinable) return rejected(NOT_A_SUPPLY);
  return pickedKeys(split.type, model, reader);
};
