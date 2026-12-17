import { toJsonSchema } from '@valibot/to-json-schema';
import { args, Query, Resolver } from '@zeltjs/graphql';
import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import { executeGraphqlRequest } from '../../index';
import { GetUserInput } from '../fixtures/gql-args-sample';
import { tsconfig } from '../fixtures/tsconfig';

@Resolver()
class StatusResolver {
  @Query()
  health() {
    return { status: true };
  }

  @Query('echo')
  value(input = args(GetUserInput)): string {
    return input.id;
  }
}

it('generates and executes an endpoint with only direct values and validated arguments', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([StatusResolver], {
    tsconfig,
    schemaAdapter: {
      toJsonSchema: (schema) => {
        if (schema !== GetUserInput) throw new Error('Unexpected argument schema');
        return toJsonSchema(GetUserInput);
      },
    },
    schemaResolver: (modulePath) => import(/* @vite-ignore */ modulePath),
  });
  expect(runtime.models).toBeUndefined();
  expect(runtime.schemaSdl).toContain('status: Boolean!');
  const result = await executeGraphqlRequest({
    runtime,
    resolvers: [StatusResolver],
    resolveResolver: (resolver) => new resolver(),
    request: { query: '{ health { status } echo(id: "hello") }' },
  });
  expect(result).toEqual({ data: { health: { status: true }, echo: 'hello' } });
});
