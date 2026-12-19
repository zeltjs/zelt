import type { ModelTypeReader } from '../typescript/main';
import { isLibSymbol, typeText } from '../typescript/main';
import type { Read } from '../typescript/read.types';
import { absent, ok, rejected } from '../typescript/read.types';

type Type = import('typescript').Type;

/** `Pick<Model, keys>`: the model it selects from and the selected property names. */
export type PickRef = { readonly model: Type; readonly keys: readonly string[] };

export const PICK_HINT = 'If using an alias, write Pick<Model, keys> directly';

// Inherited properties belong to the base declaration even when a derived model was selected.
export const readPick = (type: Type, reader: ModelTypeReader): Read<PickRef> => {
  if (!isLibSymbol(type.aliasSymbol, 'Pick')) return absent;
  const model = type.aliasTypeArguments?.[0];
  if (!model) return rejected(`cannot tell which model ${typeText(type, reader)} picks from`);
  const keys = reader.checker.getPropertiesOfType(type).map((property) => property.name);
  return ok({ model, keys });
};
