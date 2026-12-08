import { describe, expect, it, vi } from 'vitest';
import { gqlScalar } from './gql-scalar.lib';
import { Mutation, Query, ResolveMultiField, Resolver } from './graphql.decorator';
import type { GraphqlResolverClass } from './graphql-metadata.lib';
import { computeGraphqlPrebuiltHash } from './prebuilt-hash.lib';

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
    const original = String.prototype.localeCompare;
    const compare = vi.spyOn(String.prototype, 'localeCompare');
    let english: string;
    let swedish: string;
    try {
      compare.mockImplementation(function (this: string, other: string) {
        return original.call(this, other, 'en-US');
      });
      english = await computeGraphqlPrebuiltHash('/graphql', [ÄResolver, ZResolver]);
      compare.mockImplementation(function (this: string, other: string) {
        return original.call(this, other, 'sv-SE');
      });
      swedish = await computeGraphqlPrebuiltHash('/graphql', [ZResolver, ÄResolver]);
    } finally {
      compare.mockRestore();
    }
    expect(english).toBe(swedish);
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

  it('includes registered scalar names independent of scalar array order', async () => {
    const MoneyScalar = gqlScalar('Money', { serialize: (v: number) => v });
    const DateScalar = gqlScalar('DateTime', { serialize: (v: string) => v });
    const none = await computeGraphqlPrebuiltHash('/graphql', [ResolverA as GraphqlResolverClass]);
    const inOrder = await computeGraphqlPrebuiltHash(
      '/graphql',
      [ResolverA as GraphqlResolverClass],
      [MoneyScalar, DateScalar],
    );
    const reversed = await computeGraphqlPrebuiltHash(
      '/graphql',
      [ResolverA as GraphqlResolverClass],
      [DateScalar, MoneyScalar],
    );

    expect(inOrder).not.toBe(none);
    expect(inOrder).toBe(reversed);
  });
});
