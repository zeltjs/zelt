import { readScalarName } from '../../../../authoring/scalar/main';
import type { Read, TypeReader } from '../../../../read/main';
import { absent, ok, rejected } from '../../../../read/main';
import type { GraphqlModelResultShape } from '../../../../runtime/model.types';
import { isNullableOutput } from '../../../../runtime/value/main';
import { readBranded } from '../../output/main';
import { arrayElement, withoutNullish } from '../typescript/main';

type Type = import('typescript').Type;

export type Shaped = {
  readonly target: Type;
  readonly shape: GraphqlModelResultShape;
  readonly undefinable: boolean;
};

export const readShape = (type: Type, reader: TypeReader): Shaped => {
  const outer = withoutNullish(type, reader);
  const element =
    readScalarName(outer.type, reader).kind === 'absent'
      ? arrayElement(outer.type, reader)
      : undefined;
  if (!element)
    return {
      target: outer.type,
      shape: { kind: 'one', nullable: isNullableOutput(outer) },
      undefinable: outer.undefinable,
    };
  const inner = withoutNullish(element, reader);
  return {
    target: inner.type,
    shape: {
      kind: 'many',
      nullable: isNullableOutput(outer),
      itemNullable: isNullableOutput(inner),
    },
    undefinable: outer.undefinable || inner.undefinable,
  };
};

export type Reference = { readonly model: Type; readonly shape: GraphqlModelResultShape };

export const readReference = (type: Type, reader: TypeReader): Read<Reference> => {
  const shaped = readShape(type, reader);
  const target = readBranded(shaped.target, reader);
  if (target?.kind === 'rejected') return target;
  if (target?.value.kind !== 'modelRef') return absent;
  if (shaped.undefinable) return rejected('references cannot be undefined; return null instead');
  return ok({ model: target.value.target, shape: shaped.shape });
};

/** A reference fits a declared shape when it is never less null-safe or of another cardinality. */
export const fitsShape = (
  actual: GraphqlModelResultShape,
  declared: GraphqlModelResultShape,
): boolean => {
  if (actual.nullable && !declared.nullable) return false;
  if (actual.kind === 'one' || declared.kind === 'one') return actual.kind === declared.kind;
  return !actual.itemNullable || declared.itemNullable;
};
