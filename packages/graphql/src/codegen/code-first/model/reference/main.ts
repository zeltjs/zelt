import { readModelRef } from '../../../../authoring/model-ref/main';
import type { Read, TypeReader } from '../../../../read/main';
import { ok, rejected } from '../../../../read/main';
import type { GraphqlModelResultShape } from '../../../../runtime/model.types';
import { arrayElement, withoutNullish } from '../typescript/main';

type Type = import('typescript').Type;

export type Shaped = {
  readonly target: Type;
  readonly shape: GraphqlModelResultShape;
  /** GraphQL has no `undefined`; the runtime only accepts what the shape allows. */
  readonly undefinable: boolean;
};

export const readShape = (type: Type, reader: TypeReader): Shaped => {
  const outer = withoutNullish(type, reader);
  const element = arrayElement(outer.type, reader);
  if (!element)
    return {
      target: outer.type,
      shape: { kind: 'one', nullable: outer.nullable },
      undefinable: outer.undefinable,
    };
  const inner = withoutNullish(element, reader);
  return {
    target: inner.type,
    shape: { kind: 'many', nullable: outer.nullable, itemNullable: inner.nullable },
    undefinable: outer.undefinable || inner.undefinable,
  };
};

export const MISPLACED_MODEL_REF = 'ModelRef is only supported as a @Query or @Relation result';

export type Reference = { readonly model: Type; readonly shape: GraphqlModelResultShape };

export const readReference = (type: Type, reader: TypeReader): Read<Reference> => {
  const shaped = readShape(type, reader);
  const target = readModelRef(shaped.target, reader);
  if (target.kind !== 'ok') return target;
  if (shaped.undefinable) return rejected('references cannot be undefined; return null instead');
  return ok({ model: target.value, shape: shaped.shape });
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
