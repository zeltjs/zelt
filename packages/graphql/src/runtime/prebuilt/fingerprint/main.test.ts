import { describe, expect, it } from 'vitest';
import type { GraphqlResolverClass } from '../../../authoring/graphql.decorator';
import { Mutation, Query, ResolveMultiField, Resolver } from '../../../authoring/graphql.decorator';
import { computeGraphqlPrebuiltHash } from './main';

class ResolverA {}
class ResolverB {}

@Resolver()
class ÄResolver {
  @Query('first')
  Ä(): string {
    return 'first';
  }
  @Query('second')
  Z(): string {
    return 'second';
  }
}
class ZResolver {}

const queryDeclaration = (fieldName: string) => {
  @Resolver()
  class NamedResolver {
    @Query(fieldName)
    value(): string {
      return 'value';
    }
  }
  return NamedResolver;
};

const inheritedDeclaration = (fieldName: string) => {
  abstract class GeneratedResolver {
    @Query(fieldName)
    value(): string {
      return 'value';
    }
  }
  @Resolver()
  class NamedResolver extends GeneratedResolver {}
  return NamedResolver;
};

describe('computeGraphqlPrebuiltHash', () => {
  it('fingerprints declarations on an undecorated abstract base', async () => {
    const first = inheritedDeclaration('first');
    const second = inheritedDeclaration('second');
    expect(first.name).toBe(second.name);
    expect(await computeGraphqlPrebuiltHash('/graphql', [first])).not.toBe(
      await computeGraphqlPrebuiltHash('/graphql', [second]),
    );
    expect(await computeGraphqlPrebuiltHash('/graphql', [first])).toBe(
      await computeGraphqlPrebuiltHash('/graphql', [inheritedDeclaration('first')]),
    );
  });
  it('does not depend on locale collation for resolver names or operations', async () => {
    const expected = '6872f79fe20d8f85aeeaa3fafe9008552e90fc55344e92335f1db155834c4ebf';
    expect(await computeGraphqlPrebuiltHash('/graphql', [ÄResolver, ZResolver])).toBe(expected);
    expect(await computeGraphqlPrebuiltHash('/graphql', [ZResolver, ÄResolver])).toBe(expected);
  });
  it('detects changed field names without changing the resolver class name', async () => {
    const first = queryDeclaration('first');
    const second = queryDeclaration('second');
    expect(first.name).toBe(second.name);
    expect(await computeGraphqlPrebuiltHash('/graphql', [first])).not.toBe(
      await computeGraphqlPrebuiltHash('/graphql', [second]),
    );
  });

  it('detects mutation field renames and changes from query to mutation', async () => {
    const declaration = (field: string) => {
      @Resolver()
      class NamedResolver {
        @Mutation(field)
        value(): string {
          return 'value';
        }
      }
      return NamedResolver;
    };
    const first = await computeGraphqlPrebuiltHash('/graphql', [declaration('value')]);
    expect(first).not.toBe(await computeGraphqlPrebuiltHash('/graphql', [declaration('renamed')]));
    expect(first).not.toBe(
      await computeGraphqlPrebuiltHash('/graphql', [queryDeclaration('value')]),
    );
  });

  it('includes provider declarations in the startup fingerprint', async () => {
    @Resolver()
    class NamedResolver {
      @ResolveMultiField()
      value() {
        return new Map();
      }
    }
    const query = queryDeclaration('value');
    expect(query.name).toBe(NamedResolver.name);
    expect(await computeGraphqlPrebuiltHash('/graphql', [query])).not.toBe(
      await computeGraphqlPrebuiltHash('/graphql', [NamedResolver]),
    );
  });
  it('is deterministic for the same path and resolvers', async () => {
    const first = await computeGraphqlPrebuiltHash('/graphql', [
      ResolverA as GraphqlResolverClass,
      ResolverB as GraphqlResolverClass,
    ]);
    const second = await computeGraphqlPrebuiltHash('/graphql', [
      ResolverA as GraphqlResolverClass,
      ResolverB as GraphqlResolverClass,
    ]);

    expect(first).toBe(second);
  });

  it('is independent of resolver array order', async () => {
    const inOrder = await computeGraphqlPrebuiltHash('/graphql', [
      ResolverA as GraphqlResolverClass,
      ResolverB as GraphqlResolverClass,
    ]);
    const reversed = await computeGraphqlPrebuiltHash('/graphql', [
      ResolverB as GraphqlResolverClass,
      ResolverA as GraphqlResolverClass,
    ]);

    expect(inOrder).toBe(reversed);
  });

  it('changes when the path changes', async () => {
    const a = await computeGraphqlPrebuiltHash('/graphql', [ResolverA as GraphqlResolverClass]);
    const b = await computeGraphqlPrebuiltHash('/other', [ResolverA as GraphqlResolverClass]);

    expect(a).not.toBe(b);
  });

  it('changes when the resolver set changes', async () => {
    const a = await computeGraphqlPrebuiltHash('/graphql', [ResolverA as GraphqlResolverClass]);
    const b = await computeGraphqlPrebuiltHash('/graphql', [
      ResolverA as GraphqlResolverClass,
      ResolverB as GraphqlResolverClass,
    ]);

    expect(a).not.toBe(b);
  });
});

const stackedQueries = (first: string, second: string) => {
  @Resolver()
  class StackedResolver {
    @Query(first)
    @Query(second)
    value(): string {
      return 'value';
    }
  }
  return StackedResolver;
};

it('fingerprints operation order within one method', async () => {
  expect(
    await computeGraphqlPrebuiltHash('/graphql', [stackedQueries('first', 'second')]),
  ).not.toBe(await computeGraphqlPrebuiltHash('/graphql', [stackedQueries('second', 'first')]));
});
