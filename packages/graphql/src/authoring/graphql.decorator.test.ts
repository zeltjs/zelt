import { getClassMetadata } from '@zeltjs/decorator-metadata';
import { describe, expect, it } from 'vitest';
import {
  getResolverMetadata,
  Mutation,
  Query,
  ResolveMultiField,
  Resolver,
} from './graphql.decorator';

type User = { id: string; posts: readonly string[] };

@Resolver()
class UserResolver {
  @Query() user() {
    return { id: '1' };
  }
  @Mutation() createUser() {
    return { id: '2' };
  }
  @ResolveMultiField() posts(_parent: Pick<User, 'id'>): Pick<User, 'posts'> {
    return { posts: [] };
  }
}
describe('GraphQL resolver decorators', () => {
  it('records resolver and operation metadata', () => {
    expect(getResolverMetadata(UserResolver)).toEqual({ kind: 'resolver' });

    const meta = getClassMetadata(UserResolver);
    expect(meta?.methods).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'user',
          props: expect.arrayContaining([{ kind: 'query' }]),
        }),
        expect.objectContaining({
          name: 'createUser',
          props: expect.arrayContaining([{ kind: 'mutation' }]),
        }),
        expect.objectContaining({
          name: 'posts',
          props: expect.arrayContaining([{ kind: 'resolveMultiField' }]),
        }),
      ]),
    );
  });
});
