import { resolve } from 'node:path';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { readScalarOutput } from './graphql-output-scalar.lib';
import { createGraphqlExecutor } from './graphql-runtime.lib';
import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
import type { GqlOutput, GqlScalar } from './index';
import { gqlScalar, Query, ResolveField, ResolveMultiField, Resolver } from './index';
import type {
  Seconds as Duration,
  GqlOutput as Identity,
  SecondsScalar as SecondsCodec,
} from './test/fixtures/scalar-aliases';

export const EpochMillisScalar = gqlScalar<number>('EpochMillis', { serialize: (value) => value });
type EpochMillis = GqlOutput<typeof EpochMillisScalar>;
type Nil = null;
interface Summary {
  readonly elapsed: Duration;
}
type Maybe<T> = T | null;
type Timeline = {
  readonly id: string;
  readonly at: EpochMillis;
  readonly elapsed: Duration;
  readonly times: readonly (GqlOutput<typeof SecondsCodec> | Nil)[] | null;
  readonly next: EpochMillis | Nil;
  readonly plain: Maybe<Identity<number>>;
};

@Resolver()
class TimelineResolver {
  @Query()
  timeline(): Pick<Timeline, 'id'> {
    return { id: 't1' };
  }

  @Query()
  timestamps(): readonly (Duration | Nil)[] | null {
    return [1, null];
  }

  @Query()
  summary(): Promise<Summary | null> {
    return Promise.resolve({ elapsed: 5 });
  }

  @Query()
  now(): Promise<EpochMillis> {
    return Promise.resolve(1700000000000);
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

it('resolves declared scalars across imports, arrays and nullable fields', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([TimelineResolver], {
    tsconfig: resolve(__dirname, '../tsconfig.json'),
  });
  expect.soft(runtime.schemaSdl).toContain('at: EpochMillis!');
  expect.soft(runtime.schemaSdl).toContain('elapsed: Seconds!');
  expect.soft(runtime.schemaSdl).toMatch(/times: \[Seconds\]\n/);
  expect.soft(runtime.schemaSdl).toMatch(/next: EpochMillis\n/);
  expect.soft(runtime.schemaSdl).toMatch(/plain: Float\n/);
  expect.soft(runtime.schemaSdl).toContain('now: EpochMillis!');
  expect.soft(runtime.schemaSdl).toMatch(/summary: Summary\n/);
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
    query: '{ timestamps now summary { elapsed } timeline { at elapsed times next plain } }',
  });
  expect(result.errors).toBeUndefined();
  expect(result.data).toEqual({
    timestamps: ['1', null],
    now: 1700000000000,
    summary: { elapsed: '5' },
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
type Json = GqlOutput<typeof JsonScalar>;
type EventBox = {
  readonly id: string;
  readonly at: EpochMillis;
  readonly payload: Json | Nil;
  readonly history: readonly (Json | Nil)[];
};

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

it('keeps explicit nulls erased by unknown on roots and models', async () => {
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
  instant(): EpochMillis | number {
    return 1700000000000;
  }
}

type MixedEvent = {
  id: string;
  instant: EpochMillis & { unit?: 'ms' };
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

type Indirect = EpochMillis;
type Output<T> = GqlOutput<T>;
type Box<T> = { id: string; at: GqlOutput<T> };
type Event = Box<typeof EpochMillisScalar>;

@Resolver()
class IndirectResolver {
  @Query()
  instant(): Indirect {
    return 1;
  }
}

@Resolver()
class WrapperResolver {
  @Query()
  instant(): Output<typeof EpochMillisScalar> {
    return 1;
  }
}

@Resolver()
class GenericRootResolver {
  @Query()
  event(): Box<typeof EpochMillisScalar> {
    return { id: 'e1', at: 1 };
  }
}

@Resolver()
class GenericModelResolver {
  @Query()
  event(): Pick<Event, 'id'> {
    return { id: 'e1' };
  }

  @ResolveMultiField()
  values(ref: Pick<Event, 'id'>): Event {
    return { ...ref, at: 1 };
  }
}

it.each([
  [IndirectResolver, /GqlOutput.*typeof/i],
  [WrapperResolver, /GqlOutput.*typeof/i],
  [GenericRootResolver, /GqlOutput.*typeof/i],
  [GenericModelResolver, /GqlOutput.*typeof/i],
  [MixedEventResolver, /instant: GqlOutput.*intersection/i],
  [PrivateEventResolver, /PrivateScalar.*named export/i],
  [MissingScalarResolver, /GqlOutput.*typeof/i],
  [MixedScalarResolver, /GqlOutput.*union/i],
] as const)(
  'rejects unsupported scalar declarations in %s',
  async (resolver, reason) => {
    const generated = generateGraphqlRuntimeForResolvers([resolver], {
      tsconfig: resolve(__dirname, '../tsconfig.json'),
    });
    await expect(generated).rejects.toThrow(reason);
    await expect(generated).rejects.toThrow(/graphql-output-alias\.test\.ts:\d+:\d+/);
  },
  30_000,
);

it('bounds symbol lookups for ordinary aliases shared by both branches of a union', () => {
  const declarations = ['type A0 = number;'];
  for (let i = 1; i <= 12; i++) {
    declarations.push(`type A${i} = A${i - 1} | A${i - 1};`);
  }
  const file = ts.createSourceFile(
    'aliases.ts',
    declarations.join('\n'),
    ts.ScriptTarget.Latest,
    true,
  );
  const options = { noLib: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name) => (name === file.fileName ? file : undefined);
  const checker = ts.createProgram([file.fileName], options, host).getTypeChecker();
  const last = file.statements.at(-1);
  if (!last || !ts.isTypeAliasDeclaration(last)) throw new Error('Missing final alias');
  const type = checker.getTypeFromTypeNode(last.type);
  const lookups = vi.spyOn(checker, 'getSymbolAtLocation');
  const result = readScalarOutput(last.type, type, { checker, ts });
  expect(result.kind).toBe('absent');
  const leaves = lookups.mock.calls.filter(([node]) => node.getText() === 'A0');
  expect(leaves.length).toBeLessThanOrEqual(2);
});
