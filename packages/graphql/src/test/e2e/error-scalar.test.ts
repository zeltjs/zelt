import { createApp, http } from '@zeltjs/core';
import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GqlOutput, ModelRef } from '../../index';
import {
  computeGraphqlPrebuiltHash,
  gqlScalar,
  graphql,
  Query,
  ResolveMultiField,
  Resolver,
} from '../../index';
import { tsconfig } from '../fixtures/tsconfig';

const issue = gqlScalar('Issue', {
  serialize: (value: { message: string }) => (value instanceof Error ? 'reported' : 'ordinary'),
});
type Issue = GqlOutput<typeof issue>;
type Ticket = { id: string; issue: Issue; label: string; message: string };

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

  @Query()
  ticket(): ModelRef<Ticket> {
    return Object.assign(new Error('reference data'), { id: '1' });
  }

  @ResolveMultiField()
  message(_row: Pick<Ticket, 'id'>): Pick<Ticket, 'message'> {
    return new Error('declared message');
  }

  @ResolveMultiField()
  load(_row: Pick<Ticket, 'id'>): Pick<Ticket, 'issue'> {
    return { issue: this.issue() };
  }

  @ResolveMultiField()
  describe(row: Pick<Ticket, 'issue'>): Pick<Ticket, 'label'> {
    return { label: row.issue instanceof Error ? 'consumed' : 'ordinary' };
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
    const query = '{ issue history { issues } ticket { id issue label message } }';
    const response = await running.http.request(`/graphql?query=${encodeURIComponent(query)}`);
    expect(await response.json()).toEqual({
      data: {
        issue: 'reported',
        history: { issues: ['reported', 'ordinary'] },
        ticket: { id: '1', issue: 'reported', label: 'consumed', message: 'declared message' },
      },
    });
  } finally {
    await running.shutdown();
  }
});
