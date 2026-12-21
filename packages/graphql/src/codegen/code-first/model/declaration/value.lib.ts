import type { Result, TypeReader } from '../../../../read/main';
import { ok, rejected } from '../../../../read/main';
import type { GraphqlOutputValue } from '../../../../runtime/value/main';
import type { GraphqlTypeContext } from '../../output/codegen';
import { resolveOutputField } from '../../output/codegen';
import { readOutput } from '../../output/main';

export const readModelValue = (
  type: import('typescript').Type,
  reader: TypeReader,
  ctx: GraphqlTypeContext,
  model: string,
  key: string,
): Result<GraphqlOutputValue> => {
  const output = readOutput(type, reader, ctx.outputTypes);
  if (output.kind === 'rejected') return output;
  try {
    return ok(resolveOutputField(ctx, model, key, output.value).value);
  } catch (error) {
    return rejected(error instanceof Error ? error.message : String(error));
  }
};
