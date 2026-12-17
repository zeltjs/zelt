import { toJsonSchema } from '@valibot/to-json-schema';
import { args, args as gqlArgs, Mutation, Query, ResolveField, Resolver } from '@zeltjs/graphql';
import type { GenericSchema } from 'valibot';
import { describe, expect, it } from 'vitest';
import { GetUserInput, RenameUserInput } from '../../../test/fixtures/gql-args-sample';
import { tsconfig } from '../../../test/fixtures/tsconfig';
import { generateSdlForResolvers } from './codegen';

function narrowToValibotSchema(value: unknown): GenericSchema;
function narrowToValibotSchema(value: unknown): unknown {
  return value;
}

const testSchemaAdapter = {
  toJsonSchema: (schema: unknown) => toJsonSchema(narrowToValibotSchema(schema)),
};

const testSchemaResolver = (modulePath: string): Promise<Record<string, unknown>> =>
  import(/* @vite-ignore */ modulePath);

type UserPublic = {
  readonly id: string;
  readonly name: string;
  readonly status: 'active' | 'disabled';
};

@Resolver()
class UserResolver {
  @Query()
  user(): Promise<UserPublic | null> {
    return Promise.resolve({ id: '1', name: 'Ada', status: 'active' });
  }

  @Query()
  users(): UserPublic[] {
    return [];
  }

  @Mutation()
  createUser(): UserPublic {
    return { id: '2', name: 'Grace', status: 'active' };
  }

  @ResolveField()
  posts(_parent: UserPublic): string[] {
    return [];
  }
}

@Resolver()
class ArgsUserResolver {
  @Query()
  userById(input = args(GetUserInput)): Promise<UserPublic | null> {
    return Promise.resolve({ id: input.id, name: 'Ada', status: 'active' });
  }

  @Mutation()
  renameUser(input = args(RenameUserInput)): UserPublic {
    return { id: input.id, name: input.name, status: 'active' };
  }
}

@Resolver()
class AliasedArgsUserResolver {
  @Query()
  userById(input = gqlArgs(GetUserInput)): Promise<UserPublic | null> {
    return Promise.resolve({ id: input.id, name: 'Ada', status: 'active' });
  }
}

@Resolver()
class BareNullResolver {
  @Query()
  nothing(): null {
    return null;
  }
}

describe('generateSdlForResolvers', () => {
  it('emits SDL from resolver return types and merges field resolvers', async () => {
    const sdl = await generateSdlForResolvers([UserResolver], {
      tsconfig,
    });

    expect(sdl).toContain(`type Query {
  user: UserPublic
  users: [UserPublic!]!
}`);
    expect(sdl).toContain(`type Mutation {
  createUser: UserPublic!
}`);
    expect(sdl).toContain(`type UserPublic {
  id: String!
  name: String!
  status: UserPublicStatus!
  posts: [String!]!
}`);
    expect(sdl).toContain(`enum UserPublicStatus {
  ACTIVE
  DISABLED
}`);
  });

  it('emits field args from args schema top-level properties', async () => {
    const sdl = await generateSdlForResolvers([ArgsUserResolver], {
      tsconfig,
      schemaAdapter: testSchemaAdapter,
      schemaResolver: testSchemaResolver,
    });

    expect(sdl).toContain(`type Query {
  userById(id: String!): UserPublic
}`);
    expect(sdl).toContain(`type Mutation {
  renameUser(id: String!, name: String!, priority: Int): UserPublic!
}`);
  });

  it('emits field args when args is imported with an alias', async () => {
    const sdl = await generateSdlForResolvers([AliasedArgsUserResolver], {
      tsconfig,
      schemaAdapter: testSchemaAdapter,
      schemaResolver: testSchemaResolver,
    });

    expect(sdl).toContain(`type Query {
  userById(id: String!): UserPublic
}`);
  });

  it('fails the build for bare null return types instead of guessing String', async () => {
    await expect(
      generateSdlForResolvers([BareNullResolver], {
        tsconfig,
      }),
    ).rejects.toThrow(/null/i);
  });

  it('fails the build when args is used without a schemaAdapter', async () => {
    await expect(
      generateSdlForResolvers([ArgsUserResolver], {
        tsconfig,
      }),
    ).rejects.toThrow('args() requires the schemaAdapter option: ArgsUserResolver.userById');
  });

  it('fails the build when @ResolveField method has no parent parameter', async () => {
    @Resolver()
    class OrphanFieldResolver {
      @ResolveField()
      orphan(): string {
        return '';
      }
    }

    await expect(
      generateSdlForResolvers([OrphanFieldResolver], {
        tsconfig,
      }),
    ).rejects.toThrow(/parent type/i);
  });
});
