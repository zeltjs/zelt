import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { GraphqlResolverClass } from './graphql-metadata.lib';
import type { GeneratedGraphqlRuntime } from './graphql-runtime.lib';
import { createGraphqlExecutor } from './graphql-runtime.lib';
import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
import type { GqlOutput, ID } from './index';
import { gqlScalar, Query, ResolveField, ResolveMultiField, Resolver } from './index';
import type * as Scalars from './test/fixtures/scalars';
import type { EpochMillis, Json } from './test/fixtures/scalars';
import { EpochMillisScalar, JsonScalar } from './test/fixtures/scalars';

type Output<T> = GqlOutput<T>;
type Nil = null;
type Maybe<T> = T | null;
interface Box<T> {
  readonly at: GqlOutput<T>;
}
type Row = { readonly startAt: EpochMillis };

/** One row per way of writing a scalar type; model fields and root outputs must read each alike. */
const SPELLINGS = {
  direct: 'EpochMillis!',
  alias: 'EpochMillis!',
  namespaced: 'EpochMillis!',
  generic: 'EpochMillis!',
  nil: 'EpochMillis',
  maybe: 'EpochMillis',
  optional: 'EpochMillis',
  list: '[EpochMillis!]!',
  nullableItems: '[EpochMillis]',
  boxed: 'EpochMillis!',
  indexed: 'EpochMillis!',
  picked: 'EpochMillis!',
  json: 'JSON!',
  jsonOrNull: 'JSON',
  id: 'ID!',
  plain: 'Float!',
} as const;

interface Spellings {
  readonly direct: GqlOutput<typeof EpochMillisScalar>;
  readonly alias: EpochMillis;
  readonly namespaced: GqlOutput<typeof Scalars.EpochMillisScalar>;
  readonly generic: Output<typeof EpochMillisScalar>;
  readonly nil: EpochMillis | Nil;
  readonly maybe: Maybe<EpochMillis>;
  readonly optional?: EpochMillis;
  readonly list: readonly EpochMillis[];
  readonly nullableItems: readonly (EpochMillis | null)[] | null;
  readonly boxed: Box<typeof EpochMillisScalar>['at'];
  readonly indexed: Row['startAt'];
  readonly picked: Pick<Row, 'startAt'>['startAt'];
  readonly json: Json;
  readonly jsonOrNull: Json | null;
  readonly id: ID;
  readonly plain: number;
}

interface Reservation extends Omit<Spellings, 'id'> {
  readonly id: string;
  readonly $startAt: Date;
}
// A second declaration merges like `declare module` augmenting a generated model.
interface Reservation {
  readonly startAt: EpochMillis;
}

const values = (at: number): Omit<Spellings, 'id' | 'optional'> => ({
  direct: at,
  alias: at,
  namespaced: at,
  generic: at,
  nil: null,
  maybe: at,
  list: [at],
  nullableItems: [at, null],
  boxed: at,
  indexed: at,
  picked: at,
  json: { nested: [1, 'two'] },
  jsonOrNull: 5,
  plain: at,
});

@Resolver()
class Reservations {
  @Query()
  reservation(): Pick<Reservation, 'id'> {
    return { id: 'r1' };
  }

  @Query()
  spellings(): Spellings {
    return { id: 's1', ...values(2) };
  }

  @ResolveMultiField()
  load(
    refs: readonly Pick<Reservation, 'id'>[],
  ): ReadonlyMap<string, Pick<Reservation, Exclude<keyof Reservation, 'startAt'>>> {
    return new Map(
      refs.map(({ id }) => [id, { id, $startAt: new Date(1_700_000_000_000), ...values(1) }]),
    );
  }

  @ResolveField()
  startAt(reservation: Pick<Reservation, '$startAt'>): EpochMillis {
    return reservation.$startAt.getTime();
  }
}

const tsconfig = resolve(__dirname, '../tsconfig.json');
const scalars = [EpochMillisScalar, JsonScalar];
let generated: GeneratedGraphqlRuntime;

beforeAll(async () => {
  generated = await generateGraphqlRuntimeForResolvers([Reservations], { tsconfig, scalars });
}, 30_000);

const fieldsOf = (sdl: string, typeName: string): Readonly<Record<string, string>> => {
  const body = new RegExp(`type ${typeName} \\{\\n([^}]*)\\}`).exec(sdl)?.[1];
  if (body === undefined) throw new Error(`missing type ${typeName}`);
  return Object.fromEntries(
    body
      .trim()
      .split('\n')
      .map((line) => line.trim().split(': ')),
  );
};

describe('custom scalars read from the type', () => {
  it('reads every spelling the same way on model fields and root outputs', () => {
    const { id: _modelId, ...modelSpellings } = SPELLINGS;
    expect(fieldsOf(generated.schemaSdl, 'Reservation')).toEqual({
      ...modelSpellings,
      id: 'String!',
      startAt: 'EpochMillis!',
    });
    expect(fieldsOf(generated.schemaSdl, 'Spellings')).toEqual(SPELLINGS);
    expect(generated.schemaSdl).toContain('scalar EpochMillis');
    expect(generated.schemaSdl).toContain('scalar JSON');
  });

  it('serializes model and root values through the registered codecs', async () => {
    const execute = createGraphqlExecutor({
      runtime: generated,
      resolvers: [Reservations],
      resolveResolver: () => new Reservations(),
      scalars,
    });
    const result = await execute({
      query: `{
        reservation { startAt direct list nullableItems json jsonOrNull plain }
        spellings { boxed nil maybe json }
      }`,
    });
    expect(result).toEqual({
      data: {
        reservation: {
          startAt: 'ms:1700000000000',
          direct: 'ms:1',
          list: ['ms:1'],
          nullableItems: ['ms:1', null],
          json: { json: { nested: [1, 'two'] } },
          jsonOrNull: { json: 5 },
          plain: 1,
        },
        spellings: {
          boxed: 'ms:2',
          nil: null,
          maybe: 'ms:2',
          json: { json: { nested: [1, 'two'] } },
        },
      },
    });
  });

  it('calls a codec with the registered codec as its receiver', async () => {
    const codec = {
      unit: 'ms',
      serialize(this: { readonly unit: string }, value: number) {
        return `${value}${this.unit}`;
      },
    };
    const Receiver = gqlScalar('EpochMillis', codec);
    const execute = createGraphqlExecutor({
      runtime: generated,
      resolvers: [Reservations],
      resolveResolver: () => new Reservations(),
      scalars: [Receiver, JsonScalar],
    });
    const result = await execute({ query: '{ spellings { direct } }' });
    expect(result).toEqual({ data: { spellings: { direct: '2ms' } } });
  });

  it('refuses to start when a declared scalar has no codec', () => {
    expect(() =>
      createGraphqlExecutor({
        runtime: generated,
        resolvers: [Reservations],
        resolveResolver: () => new Reservations(),
        scalars: [EpochMillisScalar],
      }),
    ).toThrow('GraphQL scalar JSON has no codec; add it to graphql({ scalars })');
  });
});

describe('scalar types that cannot be read', () => {
  const SecondsScalar = gqlScalar('Seconds', { serialize: (value: number) => value });
  type Seconds = GqlOutput<typeof SecondsScalar>;

  const generate = (resolver: GraphqlResolverClass) =>
    generateGraphqlRuntimeForResolvers([resolver], {
      tsconfig,
      scalars: [...scalars, SecondsScalar],
    });

  it('rejects a scalar mixed with plain values on a root output', async () => {
    @Resolver()
    class Mixed {
      @Query()
      mixed(): EpochMillis | string {
        return 'x';
      }
    }
    await expect(generate(Mixed)).rejects.toThrow(
      'Unsupported GraphQL output of Mixed.mixed: mixes scalar EpochMillis with other values',
    );
  });

  it('rejects two scalars in one model property', async () => {
    type Window = { readonly id: string; readonly at: EpochMillis | Seconds };
    @Resolver()
    class Windows {
      @Query()
      window(): Pick<Window, 'id'> {
        return { id: 'w' };
      }

      @ResolveMultiField()
      load(refs: readonly Pick<Window, 'id'>[]): ReadonlyMap<string, Window> {
        return new Map(refs.map(({ id }) => [id, { id, at: 1 }]));
      }
    }
    await expect(generate(Windows)).rejects.toThrow(
      'Window.at: mixes scalars EpochMillis, Seconds',
    );
  });

  it('rejects a scalar name that is not a GraphQL name', async () => {
    const Dashed = gqlScalar('epoch-millis', { serialize: (value: number) => value });
    @Resolver()
    class DashedOutput {
      @Query()
      dashed(): GqlOutput<typeof Dashed> {
        return 1;
      }
    }
    await expect(generate(DashedOutput)).rejects.toThrow(
      'invalid GraphQL scalar name epoch-millis',
    );
    await expect(
      generateGraphqlRuntimeForResolvers([DashedOutput], { tsconfig, scalars: [Dashed] }),
    ).rejects.toThrow('invalid GraphQL scalar name epoch-millis');
  });

  it('rejects registering a scalar under a built-in name', async () => {
    const Id = gqlScalar('ID', { serialize: (value: string) => `custom:${value}` });
    await expect(
      generateGraphqlRuntimeForResolvers([Reservations], { tsconfig, scalars: [Id] }),
    ).rejects.toThrow('invalid GraphQL scalar name ID');
  });

  it('rejects a computed field whose scalar the model property does not declare', async () => {
    type Slot = { readonly id: string; readonly $at: Date; readonly startAt: number };
    @Resolver()
    class Slots {
      @Query()
      slot(): Pick<Slot, 'id'> {
        return { id: 's' };
      }

      @ResolveField()
      startAt(slot: Pick<Slot, '$at'>): EpochMillis {
        return slot.$at.getTime();
      }
    }
    await expect(generate(Slots)).rejects.toThrow(
      'returns scalar EpochMillis, but Slot.startAt does not declare it',
    );
  });

  it('rejects a computed field returning a scalar mixed with plain values', async () => {
    type Slot = { readonly id: string; readonly startAt: number };
    @Resolver()
    class MixedSlots {
      @Query()
      slot(): Pick<Slot, 'id'> {
        return { id: 's' };
      }

      @ResolveField()
      startAt(_slot: Pick<Slot, 'id'>): EpochMillis | number {
        return 1;
      }
    }
    await expect(generate(MixedSlots)).rejects.toThrow(
      'Slot.startAt resolver: mixes scalar EpochMillis with other values',
    );
  });

  it('reads a computed field returning a recursive array type', async () => {
    type Loop = readonly Loop[];
    type Doc = { readonly id: string; readonly body: Json };
    @Resolver()
    class Docs {
      @Query()
      doc(): Pick<Doc, 'id'> {
        return { id: 'd' };
      }

      @ResolveField()
      body(_doc: Pick<Doc, 'id'>): Loop {
        return [];
      }
    }
    const runtime = await generate(Docs);
    expect(fieldsOf(runtime.schemaSdl, 'Doc')).toEqual({ id: 'String!', body: 'JSON!' });
  });

  it('rejects a union whose members share a name', async () => {
    @Resolver()
    class Choices {
      @Query()
      choice(): Choice {
        return { a: 'x' };
      }
    }
    await expect(generate(Choices)).rejects.toThrow('union Choice has two members named Left');
  });
});

declare namespace First {
  interface Left {
    readonly a: string;
  }
}
declare namespace Second {
  interface Left {
    readonly b: number;
  }
}
type Choice = First.Left | Second.Left;

describe('root outputs without scalars', () => {
  type Cat = { readonly meow: string };
  type Dog = { readonly bark: string };
  type Pet = Cat | Dog | null;
  type Maybe<T> = T | null;
  type Wild = Cat | Dog;
  type Farm = { readonly cow: string } | { readonly hen: string };
  type Extended = { readonly label: string } & { readonly at: EpochMillis };

  @Resolver()
  class Shapes {
    @Query()
    pet(): Pet {
      return null;
    }

    @Query()
    extended(): Extended {
      return { label: 'x', at: 1 };
    }

    @Query()
    wild(): Maybe<Wild> {
      return null;
    }

    @Query()
    farm(): Maybe<Farm> {
      return null;
    }
  }

  const makeTwin = (kind: 'text' | 'number'): GraphqlResolverClass => {
    if (kind === 'text') {
      @Resolver()
      class Twin {
        @Query()
        twin(): string {
          return 'text';
        }
      }
      return Twin;
    }
    @Resolver()
    class Twin {
      @Query()
      twin(): EpochMillis {
        return 1;
      }
    }
    return Twin;
  };

  it('names a nullable union after its alias and reads object intersections', async () => {
    const runtime = await generateGraphqlRuntimeForResolvers([Shapes], { tsconfig, scalars });
    expect(runtime.schemaSdl).toContain('union Pet = Cat | Dog');
    expect(runtime.schemaSdl).toContain('  pet: Pet\n');
    expect(runtime.schemaSdl).toContain('  wild: Wild\n');
    expect(runtime.schemaSdl).toContain('  farm: Farm\n');
    expect(fieldsOf(runtime.schemaSdl, 'Extended')).toEqual({
      label: 'String!',
      at: 'EpochMillis!',
    });
  });

  it('names an object returned through PromiseLike after the object', async () => {
    type Profile = { readonly name: string };
    @Resolver()
    class Profiles {
      @Query()
      profile(): PromiseLike<Profile> {
        return Promise.resolve({ name: 'p' });
      }
    }
    const runtime = await generateGraphqlRuntimeForResolvers([Profiles], { tsconfig, scalars });
    expect(fieldsOf(runtime.schemaSdl, 'Query')).toEqual({ profile: 'Profile!' });
  });

  it('reads an overloaded method from its implementation', async () => {
    @Resolver()
    class Overloaded {
      value(flag: true): string;
      value(flag?: false): string | null;
      @Query()
      value(flag?: boolean): string | null {
        return flag ? 'set' : null;
      }
    }
    const runtime = await generateGraphqlRuntimeForResolvers([Overloaded], { tsconfig, scalars });
    expect(fieldsOf(runtime.schemaSdl, 'Query')).toEqual({ value: 'String' });
  });

  it('reads the resolver class at its recorded position when a file declares the name twice', async () => {
    const runtime = await generateGraphqlRuntimeForResolvers([makeTwin('number')], {
      tsconfig,
      scalars,
    });
    expect(fieldsOf(runtime.schemaSdl, 'Query')).toEqual({ twin: 'EpochMillis!' });
  });
});
