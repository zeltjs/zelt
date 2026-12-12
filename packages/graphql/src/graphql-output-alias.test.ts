import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { createGraphqlExecutor } from './graphql-runtime.lib';
import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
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
type Timeline = {
  readonly id: string;
  readonly at: Output<typeof EpochMillisScalar>;
  readonly elapsed: Seconds;
  readonly times: Times<typeof SecondsCodec>;
  readonly next: Maybe<Maybe<Forward<typeof EpochMillisScalar>>>;
  readonly plain: Maybe<number>;
};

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
