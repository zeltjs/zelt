import type { GraphqlModelValue } from '../../../../runtime/model.types';
import type { GraphqlTypeContext } from '../../output/codegen';
import { resolveOutputField } from '../../output/codegen';
import { getNamedTypeFromTsType, primitiveName, readOutput } from '../../output/main';
import type { ModelTypeReader } from '../typescript/main';
import { arrayElement, withoutNullish } from '../typescript/main';
import type { Result } from '../typescript/read.types';
import { ok, rejected } from '../typescript/read.types';

export const readModelValue = (
  type: import('typescript').Type,
  reader: ModelTypeReader,
  ctx: GraphqlTypeContext,
  model: string,
  key: string,
): Result<GraphqlModelValue> => {
  const output = readOutput(type, reader, ctx.outputTypes);
  if (output.kind === 'rejected') return output;
  const hint = getNamedTypeFromTsType(type, reader.checker, reader.ts);
  try {
    return ok(resolveOutputField(ctx, model, key, output.value, hint).value);
  } catch (error) {
    return rejected(error instanceof Error ? error.message : String(error));
  }
};

// Private data has no SDL definition. Only validate its primitive and list structure.
export const readDependency = (
  type: import('typescript').Type,
  reader: ModelTypeReader,
  seen: ReadonlySet<import('typescript').Type> = new Set(),
): GraphqlModelValue => {
  const split = withoutNullish(type, reader);
  const raw = split.type;
  if (seen.has(raw)) return { kind: 'opaque' };
  const name = primitiveName(reader.checker.getBaseTypeOfLiteralType(raw), reader);
  const item = arrayElement(raw, reader);
  const base: GraphqlModelValue = name
    ? { kind: 'scalar', name }
    : item
      ? { kind: 'array', item: readDependency(item, reader, new Set([...seen, raw])) }
      : { kind: 'opaque' };
  const inner: GraphqlModelValue = split.nullable ? { kind: 'nullable', inner: base } : base;
  return split.undefinable ? { kind: 'optional', inner } : inner;
};
