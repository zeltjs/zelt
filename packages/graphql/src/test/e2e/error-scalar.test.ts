import { createApp, http } from '@zeltjs/core';
import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GqlOutput } from '../../index';
import { computeGraphqlPrebuiltHash, gqlScalar, graphql, Query, Resolver } from '../../index';
import { tsconfig } from '../fixtures/tsconfig';

const issue = gqlScalar('Issue', {
  serialize: (value: { message: string }) => (value instanceof Error ? 'reported' : 'ordinary'),
});
type Issue = GqlOutput<typeof issue>;

@Resolver()
class Tickets {
  @Query()
  issue(): Issue {
    return new Error('sensitive');
  }

  @Query()
  history(): { issues: readonly Issue[] } {
    return { issues: [this.issue(), { message: 'ok' }] };
  }
}

it('reads Error data according to the declared reference, row and scalar outputs', async () => {
  const resolvers = [Tickets];
  const scalars = [issue];
  const generated = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig, scalars });
  const runtime = { ...generated, scalars: undefined };
  const resolversHash = await computeGraphqlPrebuiltHash('/graphql', resolvers);
  const running = await createApp([
    http({ children: [graphql({ path: '/graphql', resolvers, scalars })] }),
  ]).createRuntime({
    prebuilt: { version: 1, features: { graphql: { graphql: { runtime, resolversHash } } } },
  });
  try {
    const query = '{ issue history { issues } }';
    const response = await running.http.request(`/graphql?query=${encodeURIComponent(query)}`);
    expect(await response.json()).toEqual({
      data: {
        issue: 'reported',
        history: { issues: ['reported', 'ordinary'] },
      },
    });
  } finally {
    await running.shutdown();
  }
});
