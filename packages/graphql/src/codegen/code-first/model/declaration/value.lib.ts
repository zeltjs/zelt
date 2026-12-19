import type { GraphqlModelValue } from '../../../../runtime/model.types';
import { MAX_LIST_DEPTH } from '../../../../runtime/model.types';
import type { GraphqlTypeContext } from '../../output/codegen';
import { resolveOutputField } from '../../output/codegen';
import { primitiveName, readOutput } from '../../output/main';
import type { ModelTypeReader } from '../typescript/main';
import { arrayElement, isPromiseLike, withoutNullish } from '../typescript/main';
import type { Result } from '../typescript/read.types';
import { map, ok, rejected } from '../typescript/read.types';

export const readModelValue = (
  type: import('typescript').Type,
  reader: ModelTypeReader,
  ctx: GraphqlTypeContext,
  model: string,
  key: string,
): Result<GraphqlModelValue> => {
  const output = readOutput(type, reader, ctx.outputTypes);
  if (output.kind === 'rejected') return output;
  try {
    return ok(resolveOutputField(ctx, model, key, output.value).value);
  } catch (error) {
    return rejected(error instanceof Error ? error.message : String(error));
  }
};

// Private data has no SDL definition. Only validate its primitive and list structure.
export const readDependency = (
  type: import('typescript').Type,
  reader: ModelTypeReader,
  seen: ReadonlySet<import('typescript').Type> = new Set(),
): Result<GraphqlModelValue> => {
  if (isPromiseLike(type, reader))
    return rejected('Promise is only allowed as the outer resolver return type');
  const split = withoutNullish(type, reader);
  return map(dependencyBase(split.type, reader, seen), (value) => {
    const inner: GraphqlModelValue = split.nullable ? { kind: 'nullable', inner: value } : value;
    return split.undefinable ? { kind: 'optional', inner } : inner;
  });
};

const dependencyBase = (
  raw: import('typescript').Type,
  reader: ModelTypeReader,
  seen: ReadonlySet<import('typescript').Type>,
): Result<GraphqlModelValue> => {
  if (seen.has(raw)) return ok({ kind: 'opaque' });
  const item = arrayElement(raw, reader);
  if (!item) {
    const name = primitiveName(reader.checker.getBaseTypeOfLiteralType(raw), reader);
    return ok(name ? { kind: 'primitive', name } : { kind: 'opaque' });
  }
  if (seen.size >= MAX_LIST_DEPTH)
    return rejected(`dependency exceeds ${MAX_LIST_DEPTH} nested lists`);
  return map(readDependency(item, reader, new Set([...seen, raw])), (value) => ({
    kind: 'array',
    item: value,
  }));
};
