import type { StandardSchemaV1 } from '@standard-schema/spec';
import { runInContext } from '../../../../kernel';
import { injectRequest } from '../../http-execution.feature';

/** @throws {ZeltContextNotAvailableError | TypeError} */
export const runInEntryContext = <T>(
  ctx: { request: Request; pathParams?: Record<string, string> },
  fn: () => T,
): T =>
  runInContext(() => {
    injectRequest({ request: ctx.request }, ctx.pathParams ?? {});
    return fn();
  });

type SchemaConfig<Output> = {
  readonly validate: (
    value: unknown,
  ) => StandardSchemaV1.Result<Output> | Promise<StandardSchemaV1.Result<Output>>;
};

export const createStandardSchema = <Output>({
  validate,
}: SchemaConfig<Output>): StandardSchemaV1<unknown, Output> => {
  const types: StandardSchemaV1.Types<unknown, Output> | undefined = undefined;
  return {
    '~standard': {
      version: 1,
      vendor: 'zelt-test',
      validate,
      types,
    },
  };
};
