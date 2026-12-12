import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { createGraphqlExecutor } from './graphql-runtime.lib';
import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
import type { GqlOutput, GqlScalar } from './index';
import { gqlScalar, Query, ResolveField, ResolveMultiField, Resolver } from './index';
import type {
  Output,
  Seconds,
  SecondsScalar as SecondsCodec,
  Times,
} from './test/fixtures/scalar-aliases';

export const EpochMillisScalar = gqlScalar<number>('EpochMillis', { serialize: (value) => value });
type Forward<T, Scalar = T> = Output<Scalar>;
type Maybe<T> = T | null;
interface TimelineFields<T> {
  readonly id: string;
  readonly at: Output<T>;
  readonly elapsed: Seconds;
  readonly times: Times<typeof SecondsCodec>;
  readonly next: Maybe<Maybe<Forward<typeof EpochMillisScalar>>>;
  readonly plain: Maybe<number>;
}
type Timeline = TimelineFields<typeof EpochMillisScalar>;

@Resolver()
class TimelineResolver {
  @Query()
  timeline(): Pick<Timeline, 'id'> {
    return { id: 't1' };
  }

  @Query()
  timestamps(): Times<typeof SecondsCodec> {
    return [1, null];
  }

  @Query()
  now(): Forward<typeof EpochMillisScalar> {
    return 1700000000000;
  }

  @ResolveMultiField()
  values(ref: Pick<Timeline, 'id'>): Pick<Timeline, 'id' | 'at' | 'elapsed' | 'times' | 'plain'> {
    return { ...ref, at: 1700000000000, elapsed: 2, times: [3, null], plain: 4 };
  }

  @ResolveField()
  next(parent: Pick<Timeline, 'at'>): Timeline['next'] {
    return parent.at + 1;
  }
}

it('keeps generic scalar arguments across modules, arrays and nullable aliases', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([TimelineResolver], {
    tsconfig: resolve(__dirname, '../tsconfig.json'),
  });
  expect.soft(runtime.schemaSdl).toContain('at: EpochMillis!');
  expect.soft(runtime.schemaSdl).toContain('elapsed: Seconds!');
  expect.soft(runtime.schemaSdl).toMatch(/times: \[Seconds\]\n/);
  expect.soft(runtime.schemaSdl).toMatch(/next: EpochMillis\n/);
  expect.soft(runtime.schemaSdl).toMatch(/plain: Float\n/);
  expect.soft(runtime.schemaSdl).toContain('now: EpochMillis!');
  expect.soft(runtime.schemaSdl).toMatch(/timestamps: \[Seconds\]\n/);
  expect.soft(runtime.scalarRefs?.['Seconds']).toEqual({
    modulePath: resolve(__dirname, 'test/fixtures/scalar-aliases.ts'),
    exportName: 'SecondsScalar',
  });
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [TimelineResolver],
    resolveResolver: () => new TimelineResolver(),
  });
  const result = await execute({
    query: '{ timestamps now timeline { at elapsed times next plain } }',
  });
  expect(result.errors).toBeUndefined();
  expect(result.data).toEqual({
    timestamps: ['1', null],
    now: 1700000000000,
    timeline: {
      at: 1700000000000,
      elapsed: '2',
      times: ['3', null],
      next: 1700000000001,
      plain: 4,
    },
  });
}, 30_000);

export const JsonScalar = gqlScalar<unknown>('JSON', { serialize: (value) => value });
type Json = Output<typeof JsonScalar>;
type Box<T> = {
  readonly id: string;
  readonly at: Output<T>;
  readonly payload: Json | null;
  readonly history: readonly (Json | null)[];
};
type EventBox = Box<typeof EpochMillisScalar>;

@Resolver()
class EventBoxResolver {
  @Query()
  eventBox(): Pick<EventBox, 'id'> {
    return { id: 'e1' };
  }

  @Query()
  payload(): Json | null {
    return null;
  }

  @Query()
  history(): readonly (Json | null)[] {
    return [null];
  }

  @ResolveMultiField()
  values(ref: Pick<EventBox, 'id'>): EventBox {
    return { ...ref, at: 1700000000000, payload: null, history: [null] };
  }
}

it('keeps model type arguments and explicit nulls erased by unknown', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([EventBoxResolver], {
    tsconfig: resolve(__dirname, '../tsconfig.json'),
  });
  expect.soft(runtime.schemaSdl).toContain('at: EpochMillis!');
  expect.soft(runtime.schemaSdl.match(/payload: JSON\n/g)).toHaveLength(2);
  expect.soft(runtime.schemaSdl.match(/history: \[JSON\]!/g)).toHaveLength(2);
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [EventBoxResolver],
    resolveResolver: () => new EventBoxResolver(),
  });
  const result = await execute({ query: '{ payload history eventBox { at payload history } }' });
  expect(result.errors).toBeUndefined();
  expect(result.data).toEqual({
    payload: null,
    history: [null],
    eventBox: { at: 1700000000000, payload: null, history: [null] },
  });
}, 30_000);

const _privateScalar = gqlScalar<number>('PrivateMillis', { serialize: (value) => value });
type PrivateEvent = { id: string; at: GqlOutput<typeof _privateScalar> };

@Resolver()
class PrivateEventResolver {
  @Query()
  event(): Pick<PrivateEvent, 'id'> {
    return { id: 'e1' };
  }

  @ResolveField()
  at(_event: Pick<PrivateEvent, 'id'>): number {
    return 1700000000000;
  }
}

@Resolver()
class MissingScalarResolver {
  @Query()
  timestamps(): readonly (GqlOutput<GqlScalar<number>> | null)[] {
    return [1, null];
  }
}

@Resolver()
class MixedScalarResolver {
  @Query()
  instant(): Output<typeof EpochMillisScalar> | number {
    return 1700000000000;
  }
}

type MixedEvent = {
  id: string;
  instant: Output<typeof EpochMillisScalar> & { unit?: 'ms' };
};

@Resolver()
class MixedEventResolver {
  @Query()
  mixedEvent(): Pick<MixedEvent, 'id'> {
    return { id: 'e1' };
  }

  @ResolveMultiField()
  values(ref: Pick<MixedEvent, 'id'>): MixedEvent {
    return { ...ref, instant: 1700000000000 };
  }
}

it.each([
  [MixedEventResolver, /instant: GqlOutput.*intersection/i],
  [PrivateEventResolver, /PrivateScalar.*named export/i],
  [MissingScalarResolver, /GqlOutput.*typeof/i],
  [MixedScalarResolver, /GqlOutput.*union/i],
] as const)(
  'rejects an unsupported scalar declaration in %s',
  async (resolver, reason) => {
    const generated = generateGraphqlRuntimeForResolvers([resolver], {
      tsconfig: resolve(__dirname, '../tsconfig.json'),
    });
    await expect(generated).rejects.toThrow(reason);
    await expect(generated).rejects.toThrow(/graphql-output-alias\.test\.ts:\d+:\d+/);
  },
  30_000,
);
