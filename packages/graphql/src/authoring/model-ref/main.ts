import type { Read, Result, TypeReader } from '../../read/main';
import { absent, ok, rejected } from '../../read/main';

type Type = import('typescript').Type;

const MODEL_REF_MARKER = '__zeltGraphqlModelRef';

/** The marker keeps the model type available to codegen while resolvers return only its ID. */
export type ModelRef<T extends { readonly id: string }> = {
  readonly id: T['id'];
  readonly [MODEL_REF_MARKER]?: T;
};

const marker = (type: Type, reader: TypeReader) =>
  reader.checker.getPropertyOfType(type, MODEL_REF_MARKER);

const hasReferenceId = (type: Type, model: Type, reader: TypeReader): boolean => {
  const { checker } = reader;
  const id = checker.getPropertyOfType(type, 'id');
  const targetId = checker.getPropertyOfType(model, 'id');
  if (!id || !targetId || id.flags & reader.ts.SymbolFlags.Optional) return false;
  const actual = checker.getTypeOfSymbol(id);
  const { Any, Never } = reader.ts.TypeFlags;
  if (
    actual.flags & (Any | Never) ||
    !checker.isTypeAssignableTo(actual, checker.getStringType()) ||
    !checker.isTypeAssignableTo(actual, checker.getTypeOfSymbol(targetId))
  )
    return false;
  return true;
};

const isReferenceObject = (type: Type, { checker }: TypeReader): boolean =>
  !checker.isArrayLikeType(type) &&
  !type.getCallSignatures().length &&
  !type.getConstructSignatures().length;

export const readModelRef = (type: Type, reader: TypeReader): Read<Type> => {
  // A union can hide the marker when only some of its members carry it.
  if (type.isUnion()) {
    return type.types.some((member) => marker(member, reader))
      ? rejected('unions containing ModelRef are not supported')
      : absent;
  }
  const property = marker(type, reader);
  if (!property) return absent;
  const { checker } = reader;
  if (!isReferenceObject(type, reader))
    return rejected('ModelRef must be a single object with a string id');
  const model = checker.getNonNullableType(checker.getTypeOfSymbol(property));
  if (model.isUnion()) return rejected('ModelRef must target a single model');
  if (!hasReferenceId(type, model, reader))
    return rejected('ModelRef requires a mandatory id matching the target model');
  return ok(model);
};

export const hasReferenceProperty = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Reflect.has(value, 'id');

export const readModelRefId = (value: unknown): Result<string> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return rejected('GraphQL model reference must be an object');
  const id: unknown = Reflect.get(value, 'id');
  return typeof id === 'string'
    ? ok(id)
    : rejected('GraphQL model reference must have a string id');
};

type Resolution =
  | { kind: 'ok'; value: { readonly id: string } }
  | { kind: 'failed'; error: unknown };

const resolveReference = (value: object): Resolution => {
  try {
    const id = readModelRefId(value);
    return id.kind === 'ok'
      ? { kind: 'ok', value: { id: id.value } }
      : { kind: 'failed', error: new Error(id.reason) };
  } catch (error) {
    return { kind: 'failed', error };
  }
};

// Only the output handle is shared. A provider keeps the original object, including its prototype.
export const createReferenceResolver = () => {
  const resolved = new WeakMap<object, Resolution>();
  /** @throws {Error} */
  return (value: unknown) => {
    if (typeof value !== 'object' || value === null)
      throw new Error('GraphQL model reference must be an object');
    const result = resolved.get(value) ?? resolveReference(value);
    resolved.set(value, result);
    if (result.kind === 'failed') throw result.error;
    return result.value;
  };
};
