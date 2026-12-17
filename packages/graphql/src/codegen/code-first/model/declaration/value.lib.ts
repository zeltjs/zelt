import type { GraphqlModelValue } from '../../../../runtime/model.types';
import type { GraphqlTypeContext } from '../../output/codegen';
import { resolveOutputField } from '../../output/codegen';
import { getNamedTypeFromTsType, readOutput } from '../../output/main';
import type { ModelTypeReader } from '../typescript/main';
import type { Result } from '../typescript/read.types';
import { ok, rejected } from '../typescript/read.types';

export const readModelValue = (
  type: import('typescript').Type,
  reader: ModelTypeReader,
  ctx: GraphqlTypeContext,
  model: string,
  key: string,
): Result<GraphqlModelValue> => {
  const output = readOutput(type, reader);
  if (output.kind === 'rejected') return output;
  const hint = getNamedTypeFromTsType(type, reader.checker, reader.ts);
  try {
    return ok(resolveOutputField(ctx, model, key, output.value, hint).value);
  } catch (error) {
    return rejected(error instanceof Error ? error.message : String(error));
  }
};
