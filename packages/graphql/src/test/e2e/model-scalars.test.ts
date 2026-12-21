import { createMethodDecorator } from '@zeltjs/decorator-metadata';
import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GqlOutput, ID, ModelRef } from '../../index';
import {
  createGraphqlExecutor,
  gqlScalar,
  Mutation,
  Query,
  Relation,
  ResolveMultiField,
  Resolver,
} from '../../index';
import { parseGraphqlPrebuiltEntry } from '../../runtime/prebuilt/main';
import { tsconfig } from '../fixtures/tsconfig';

class MillisCodec {
  readonly #prefix = 'ms';

  serialize(n: number) {
    return `${this.#prefix}:${n}`;
  }
}
const millis = gqlScalar('EpochMillis', new MillisCodec());
type EpochMillis = GqlOutput<typeof millis>;
type Slot = {
  id: string;
  $at: number;
  startAt: EpochMillis;
  history: readonly (EpochMillis | null)[];
  label: string;
};
@Resolver()
class Slots {
  readonly batches: string[][] = [];
  @Query()
  slots(): ModelRef<Slot>[] {
    return [{ id: '1' }, { id: '2' }, { id: '1' }];
  }
  @Query()
  now(): EpochMillis {
    return 42;
  }
  @Mutation()
  async update(): Promise<{ history: readonly (EpochMillis | null)[] } | null> {
    return { history: [42, null] };
  }
  @ResolveMultiField()
  source(row: Pick<Slot, 'id'>): Pick<Slot, '$at'> {
    return { $at: Number(row.id) };
  }
  @ResolveMultiField()
  times(
    rows: readonly Pick<Slot, 'id' | '$at'>[],
  ): ReadonlyMap<Slot['id'], Pick<Slot, 'startAt' | 'history'>> {
    this.batches.push(rows.map((row) => row.id));
    return new Map(rows.map(({ id, $at }) => [id, { startAt: $at, history: [$at, null] }]));
  }
  @ResolveMultiField()
  text(row: Pick<Slot, 'startAt'>): Pick<Slot, 'label'> {
    return { label: String(row.startAt) };
  }
}
it('uses model scalars through dependent batch providers and direct outputs', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([Slots], {
    tsconfig,
    scalars: [millis],
  });
  expect(runtime.schemaSdl).toContain('startAt: EpochMillis!');
  expect(runtime.schemaSdl).toContain('history: [EpochMillis]!');
  const entry = parseGraphqlPrebuiltEntry({ runtime, resolversHash: 'test' });
  if (!entry) throw new Error('prebuilt rejected');
  const resolver = new Slots();
  const execute = createGraphqlExecutor({
    runtime: entry.runtime,
    resolvers: [Slots],
    resolveResolver: () => resolver,
  });
  expect(await execute({ query: '{ now slots { label startAt history } }' })).toMatchObject({
    data: {
      now: 'ms:42',
      slots: ['1', '2', '1'].map((id) => ({
        label: id,
        startAt: `ms:${id}`,
        history: [`ms:${id}`, null],
      })),
    },
  });
  expect(resolver.batches).toEqual([['1', '2']]);
  expect(runtime.schemaSdl.match(/scalar EpochMillis\b/g)).toHaveLength(1);
  expect(await execute({ query: 'mutation { update { history } }' })).toEqual({
    data: { update: { history: ['ms:42', null] } },
  });
}, 30000);
it('rejects missing scalar registration', async () => {
  await expect(generateGraphqlRuntimeForResolvers([Slots], { tsconfig })).rejects.toThrow(
    'EpochMillis is not registered',
  );
});
type Loop = readonly (Loop | null)[];
type Recursive = { id: string; list: Loop };
@Resolver()
class RecursiveResolver {
  @ResolveMultiField()
  load(_row: Pick<Recursive, 'id'>): Pick<Recursive, 'list'> {
    return { list: [] };
  }
}
it('rejects recursive nullable arrays without overflowing', async () => {
  await expect(
    generateGraphqlRuntimeForResolvers([RecursiveResolver], { tsconfig }),
  ).rejects.toThrow('unsupported public property Recursive.list');
});
class BaseQuery<T> {
  value(flag: true): T;
  value(flag?: false): T | null;
  @Query()
  value(_flag?: boolean): T | null {
    return null;
  }
}
@Resolver()
class Overloaded extends BaseQuery<string> {}
it('rejects inherited overloaded queries before generating SDL', async () => {
  await expect(generateGraphqlRuntimeForResolvers([Overloaded], { tsconfig })).rejects.toThrow(
    'overloaded @Query',
  );
});

class RefQuery<T extends { id: string }> {
  @Query()
  record(): ModelRef<T> {
    throw new Error('not called');
  }
}
type RecordModel = { id: string; at: EpochMillis };
@Resolver()
class RecordResolver extends RefQuery<RecordModel> {
  @ResolveMultiField()
  stamp(_row: Pick<RecordModel, 'id'>): Pick<RecordModel, 'at'> {
    return { at: 10 };
  }
}
it('uses the concrete model of an inherited reference query', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([RecordResolver], {
    tsconfig,
    scalars: [millis],
  });
  expect(runtime.schemaSdl).toContain('record: RecordModel!');
  expect(runtime.schemaSdl).toContain('at: EpochMillis!');
});
it('rejects two codecs with the same scalar name', async () => {
  await expect(
    generateGraphqlRuntimeForResolvers([Slots], { tsconfig, scalars: [millis, millis] }),
  ).rejects.toThrow('Duplicate GraphQL scalar: EpochMillis');
});

const nullable = gqlScalar('MaybeTime', { serialize: (n: number | null | undefined) => n });
type MaybeTime = GqlOutput<typeof nullable>;
type EventRow = { id: string; time: MaybeTime };
@Resolver()
class Events {
  @Query()
  event(): ModelRef<EventRow> {
    return { id: 'e' };
  }
  @ResolveMultiField()
  timestamp(_row: Pick<EventRow, 'id'>): Pick<EventRow, 'time'> {
    return { time: null };
  }
  @Query()
  directTime(): MaybeTime {
    return undefined;
  }
}

it('retains nullish codec outputs on model and direct fields', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([Events], {
    tsconfig,
    scalars: [nullable],
  });
  expect(runtime.schemaSdl).toContain('time: MaybeTime\n');
  expect(runtime.schemaSdl).toContain('directTime: MaybeTime\n');
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Events],
    resolveResolver: () => new Events(),
  });
  expect(await execute({ query: '{ event { time } directTime }' })).toEqual({
    data: { event: { time: null }, directTime: null },
  });
});

@Resolver()
class LiteralOutputs {
  @Query()
  code(): 'A' & { brand: 'Code' } {
    throw new Error('not called');
  }
  @Query()
  rank(): 1 & { brand: 'Rank' } {
    throw new Error('not called');
  }
  @createMethodDecorator({ kind: 'other' })
  helper(): void {}
}
it('maps branded literals and ignores decorated non-GraphQL helpers', async () => {
  const { schemaSdl } = await generateGraphqlRuntimeForResolvers([LiteralOutputs], { tsconfig });
  expect(schemaSdl).toContain('code: String!');
  expect(schemaSdl).toContain('rank: Float!');
  expect(schemaSdl).not.toContain('helper');
});

type TreeNode = { id: string; next: TreeNode };
@Resolver()
class IdOnly {
  @Relation()
  next(row: Pick<TreeNode, 'id'>): ModelRef<TreeNode> {
    return row;
  }
  @ResolveMultiField()
  copy(row: Pick<TreeNode, 'next'>): Pick<TreeNode, 'id'> {
    return row.next;
  }
}
it('rejects a provider that only returns the existing id', async () => {
  await expect(generateGraphqlRuntimeForResolvers([IdOnly], { tsconfig })).rejects.toThrow(
    'provider must supply at least one field other than id',
  );
});

class DifferentRow {
  get id() {
    return 'other';
  }
  readonly at = 1;
}
@Resolver()
class DifferentId {
  @Query()
  item(): ModelRef<RecordModel> {
    return { id: 'requested' };
  }
  @ResolveMultiField()
  load(_row: Pick<RecordModel, 'id'>): Pick<RecordModel, 'id' | 'at'> {
    return new DifferentRow();
  }
}
it('checks a supplied id even when it is a prototype getter', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([DifferentId], {
    tsconfig,
    scalars: [millis],
  });
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [DifferentId],
    resolveResolver: () => new DifferentId(),
  });
  const result = await execute({ query: '{item {at}}' });
  expect(result.errors?.[0]?.message).toContain('mismatched id');
});

type Status = 'active' | 'on_hold';
type Details = { status: Status; count: number };
type Ticket = {
  id: string;
  status: Status;
  previous: readonly (Status | null)[] | null;
  details: Details;
  priority: 'high' | 'low';
};
@Resolver()
class Tickets {
  @Query()
  current(): Status {
    return 'on_hold';
  }
  @Query()
  ticket(): ModelRef<Ticket> {
    return { id: 't' };
  }
  @ResolveMultiField()
  summary(
    row: Pick<Ticket, 'id'>,
  ): Pick<Ticket, 'id' | 'status' | 'previous' | 'details' | 'priority'> {
    return {
      id: row.id,
      status: 'on_hold',
      priority: 'high',
      previous: ['active', null],
      details: { count: 1, status: 'active' },
    };
  }
}
it('shares enum definitions and wire values across direct, model and nested outputs', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([Tickets], { tsconfig });
  expect(runtime.schemaSdl.match(/enum Status\b/g)).toHaveLength(1);
  expect(runtime.schemaSdl).toContain('status: Status!');
  expect(runtime.schemaSdl).toContain('previous: [Status]');
  expect(runtime.schemaSdl).toContain('priority: TicketPriority!');
  expect(runtime.schemaSdl.match(/enum /g)).toHaveLength(2);
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Tickets],
    resolveResolver: () => new Tickets(),
  });
  expect(
    await execute({
      query: '{ current ticket {status priority previous details {status count}} }',
    }),
  ).toEqual({
    data: {
      current: 'ON_HOLD',
      ticket: {
        status: 'ON_HOLD',
        priority: 'HIGH',
        previous: ['ACTIVE', null],
        details: { status: 'ACTIVE', count: 1 },
      },
    },
  });
});

const money = gqlScalar('OpaqueMoney', { serialize: (value: { cents: number }) => value.cents });
type Money = GqlOutput<typeof money>;
type Invoice = { id: string; total: Money };

// oxlint-disable-next-line unicorn/no-thenable -- An opaque scalar may have unrelated properties.
const opaqueMoney = Object.defineProperty({ cents: 42 }, 'then', {
  get() {
    throw new Error('only the codec may inspect scalar properties');
  },
});

@Resolver()
class Invoices {
  @Query()
  price(): Money {
    return opaqueMoney;
  }

  @Query()
  receipt(): { totals: Money[] } {
    return { totals: [opaqueMoney] };
  }

  @Query()
  invoice(): ModelRef<Invoice> {
    return { id: '1' };
  }

  @ResolveMultiField()
  load(_row: Pick<Invoice, 'id'>): Pick<Invoice, 'total'> {
    return { total: opaqueMoney };
  }
}

it('passes opaque scalar inputs intact to codecs on roots, lists and model fields', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([Invoices], {
    tsconfig,
    scalars: [money],
  });
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Invoices],
    resolveResolver: () => new Invoices(),
  });
  expect(await execute({ query: '{ price receipt { totals } invoice { total } }' })).toEqual({
    data: { price: 42, receipt: { totals: [42] }, invoice: { total: 42 } },
  });
});

const callable = gqlScalar('Callable', { serialize: (value: unknown) => typeof value });
type Callable = GqlOutput<typeof callable>;

@Resolver()
class Callables {
  @Query()
  direct(): Callable {
    return () => 'executed';
  }

  @Query()
  nested(): { field: Callable } {
    return { field: () => 'executed' };
  }
}

it('lets the codec interpret a callable scalar in direct and nested fields', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([Callables], {
    tsconfig,
    scalars: [callable],
  });
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Callables],
    resolveResolver: () => new Callables(),
  });
  expect(await execute({ query: '{ direct nested { field } }' })).toEqual({
    data: { direct: 'function', nested: { field: 'function' } },
  });
});

const positive = gqlScalar('Positive', {
  serialize(value: number) {
    if (value <= 0) throw new Error('not positive');
    return value;
  },
});
type Positive = GqlOutput<typeof positive>;

@Resolver()
class Lists {
  @Query()
  matrix(): Positive[][] {
    const later = [1];
    Object.defineProperty(later, 0, {
      get() {
        throw new Error('unread element');
      },
    });
    return [[0], later];
  }
}

it('leaves no unhandled rejection when a non-null item aborts a nested list', async () => {
  const resolvers = [Lists];
  const runtime = await generateGraphqlRuntimeForResolvers(resolvers, {
    tsconfig,
    scalars: [positive],
  });
  const execute = createGraphqlExecutor({ runtime, resolvers, resolveResolver: () => new Lists() });
  const result = await execute({ query: '{matrix}' });
  expect(result.data).toBeNull();
  expect(result.errors?.map((error) => error.path)).toEqual([['matrix', 0, 0]]);
  await new Promise<void>((resolve) => setImmediate(resolve));
});

type PrivateUser = { id: string; name: string };
const masked = gqlScalar('MaskedUser', { serialize: (_value: ModelRef<PrivateUser>) => 'masked' });
type Masked = GqlOutput<typeof masked>;
@Resolver()
class MaskedUsers {
  @Query() maskedUser(): Masked {
    return { id: 'secret' };
  }
  @Query() user(): ModelRef<PrivateUser> {
    return { id: 'public' };
  }
  @ResolveMultiField() name(_row: Pick<PrivateUser, 'id'>): Pick<PrivateUser, 'name'> {
    return { name: 'Ada' };
  }
}
it('respects scalar output even when the codec consumes a model reference', async () => {
  const resolvers = [MaskedUsers];
  const runtime = await generateGraphqlRuntimeForResolvers(resolvers, {
    tsconfig,
    scalars: [masked],
  });
  const execute = createGraphqlExecutor({
    runtime,
    resolvers,
    resolveResolver: () => new MaskedUsers(),
  });
  expect(await execute({ query: '{maskedUser user{name}}' })).toEqual({
    data: { maskedUser: 'masked', user: { name: 'Ada' } },
  });
  expect((await execute({ query: '{maskedUser{id}}' })).errors).toHaveLength(1);
});

type PrivateGroup = { id: string; owner: PrivateUser };
@Resolver()
class MaskedRelation {
  @Query() group(): ModelRef<PrivateGroup> {
    return { id: 'g' };
  }
  @Relation() owner(_row: Pick<PrivateGroup, 'id'>): Masked {
    return { id: 'secret' };
  }
}
it('rejects a scalar as the result of a model relation', async () => {
  await expect(
    generateGraphqlRuntimeForResolvers([MaskedUsers, MaskedRelation], {
      tsconfig,
      scalars: [masked],
    }),
  ).rejects.toThrow('must return ModelRef');
});

const maskedId = gqlScalar('MaskedId', { serialize: (id: ID) => id.slice(-2) });
type MaskedId = GqlOutput<typeof maskedId>;
type Payload = { user: ModelRef<PrivateUser>; code: EpochMillis };
@Resolver()
class Payloads {
  @Query() payload(): Payload {
    return Object.assign(() => 0, { user: { id: '1' }, code: 12 });
  }
}
@Resolver()
class Identifiers {
  @Query() identifiers(): { raw: ID; masked: MaskedId } {
    const id: ID = 'user-42';
    return { raw: id, masked: id };
  }
}
it('serializes an ID through the declared outer scalar', async () => {
  const resolvers = [Identifiers];
  const runtime = await generateGraphqlRuntimeForResolvers(resolvers, {
    tsconfig,
    scalars: [maskedId],
  });
  const execute = createGraphqlExecutor({
    runtime,
    resolvers,
    resolveResolver: () => new Identifiers(),
  });
  expect(await execute({ query: '{identifiers{raw masked}}' })).toEqual({
    data: { identifiers: { raw: 'user-42', masked: '42' } },
  });
});
it('reads references and scalar properties on callable sources', async () => {
  const resolvers = [Payloads, MaskedUsers];
  const runtime = await generateGraphqlRuntimeForResolvers(resolvers, {
    tsconfig,
    scalars: [millis, masked],
  });
  const execute = createGraphqlExecutor({
    runtime,
    resolvers,
    resolveResolver: (resolver) => new resolver(),
  });
  expect(await execute({ query: '{payload{user{id} code}}' })).toEqual({
    data: { payload: { user: { id: '1' }, code: 'ms:12' } },
  });
});

const reserved = gqlScalar('ID', { serialize: (_id: string) => 'masked' });
@Resolver()
class ReservedId {
  @Query() token(): GqlOutput<typeof reserved> {
    return 'secret';
  }
}
it.each([true, false])(
  'rejects reserved custom scalar names (registered=%s)',
  async (registered) => {
    await expect(
      generateGraphqlRuntimeForResolvers([ReservedId], {
        tsconfig,
        scalars: registered ? [reserved] : [],
      }),
    ).rejects.toThrow('invalid GraphQL scalar name ID');
  },
);
