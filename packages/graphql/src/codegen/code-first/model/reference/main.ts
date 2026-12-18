import { MODEL_REF_MARKER } from '../../../../authoring/model-ref.types';
import type { GraphqlModelResultShape } from '../../../../runtime/model.types';
import type { ModelTypeReader } from '../typescript/main';
import { arrayElement, withoutNullish } from '../typescript/main';
import type { Read } from '../typescript/read.types';
import { absent, ok, rejected } from '../typescript/read.types';

type Type = import('typescript').Type;

export type Shaped = {
  readonly target: Type;
  readonly shape: GraphqlModelResultShape;
  /** GraphQL has no `undefined`; the runtime only accepts what the shape allows. */
  readonly undefinable: boolean;
};

export const readShape = (type: Type, reader: ModelTypeReader): Shaped => {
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

const marker = (type: Type, reader: ModelTypeReader) =>
  reader.checker.getPropertyOfType(type, MODEL_REF_MARKER);

export const readReferenceTarget = (type: Type, reader: ModelTypeReader): Read<Type> => {
  // A union can hide the marker when only some of its members carry it.
  if (type.isUnion()) {
    return type.types.some((member) => marker(member, reader))
      ? rejected('unions containing ModelRef are not supported')
      : absent;
  }
  const property = marker(type, reader);
  if (!property) return absent;
  const { checker } = reader;
  const model = checker.getNonNullableType(checker.getTypeOfSymbol(property));
  if (model.isUnion()) return rejected('ModelRef must target a single model');
  return ok(model);
};

export const readReference = (type: Type, reader: ModelTypeReader): Read<Reference> => {
  const shaped = readShape(type, reader);
  const target = readReferenceTarget(shaped.target, reader);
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
