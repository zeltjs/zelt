import type { ZeltPrebuilt } from '@zeltjs/core';
import { createApp, http, request } from '@zeltjs/core';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GeneratedGraphqlRuntime } from '../../index';
import {
  computeGraphqlPrebuiltHash,
  createGraphqlExecutor,
  graphql,
  Query,
  Relation,
  ResolveMultiField,
  Resolver,
} from '../../index';
import { tsconfig } from '../fixtures/tsconfig';

type Account = {
  id: string;
  first: string;
  last: string;
  $identity: string;
  constructor: string;
  name: string;
  labels: readonly string[] | null;
  publicEntries: readonly Entry[];
};
type Entry = { id: string; title: string; $author: string; author: Account };
type Score = { id: string; value: number };
type Call = { readonly method: string; readonly ids: readonly string[]; readonly identity: string };
const calls: Call[] = [];

@Resolver()
class Accounts {
  @Query()
  health(): { status: boolean } {
    return { status: true };
  }

  @Query('snapshot')
  async directSnapshot(): Promise<{
    id: string;
    items: readonly { label: string }[];
    note: string | null;
  }> {
    await Promise.resolve();
    return { id: 'standalone', items: [{ label: 'ready' }], note: null };
  }

  @Query('toString')
  objectLabel(): Pick<Account, 'id'> {
    return { id: 'a' };
  }

  @ResolveMultiField()
  typeLabel(account: Pick<Account, 'first'>): Pick<Account, 'constructor'> {
    return { constructor: account.first };
  }
  @Query()
  accounts(): readonly Pick<Account, 'id'>[] {
    return [{ id: 'a' }, { id: 'b' }, { id: 'a' }];
  }

  @Query()
  missing(): Pick<Account, 'id'> | null {
    return null;
  }

  @Query()
  missingStrict(): Pick<Account, 'id'> {
    return { id: 'absent' };
  }

  @Query()
  unavailable(): Pick<Account, 'id'> | null {
    return { id: 'unavailable' };
  }

  @ResolveMultiField()
  async load(
    refs: readonly Pick<Account, 'id'>[],
    req = request(),
  ): Promise<ReadonlyMap<Account['id'], Pick<Account, 'id' | 'first' | 'last' | '$identity'>>> {
    const identity = req.header('X-Identity');
    if (identity === undefined) throw new Error('Identity header required by test provider');
    await Promise.resolve();
    calls.push({ method: 'accounts', ids: refs.map((ref) => ref.id), identity });
    if (refs.some((ref) => ref.id === 'unavailable')) throw new Error('Data source unavailable');
    if (refs.some((ref) => ref.id === 'absent')) throw new Error('Account not found');
    return new Map(
      refs.map(({ id }) => [id, { id, first: id, last: 'User', $identity: identity }]),
    );
  }

  @ResolveMultiField()
  async name(
    account: Pick<Account, 'first' | 'last' | '$identity'>,
  ): Promise<Pick<Account, 'name'>> {
    await Promise.resolve();
    expect(Object.keys(account).sort()).toEqual(['$identity', 'first', 'last']);
    return { name: `${account.first} ${account.last}:${account.$identity}` };
  }

  @ResolveMultiField()
  async labels(
    accounts: readonly Pick<Account, 'id' | 'first' | '$identity'>[],
    req = request(),
  ): Promise<ReadonlyMap<Account['id'], Pick<Account, 'labels'>>> {
    await Promise.resolve();
    const identity = req.header('X-Identity');
    if (identity === undefined) throw new Error('Identity header required by test field');
    calls.push({ method: 'labels', ids: accounts.map((account) => account.id), identity });
    return new Map(
      [...accounts]
        .reverse()
        .map((account) => [
          account.id,
          { labels: account.id === 'b' ? null : [account.first, account.$identity, identity] },
        ]),
    );
  }

  @Relation()
  publicEntries(
    accounts: readonly Pick<Account, 'id'>[],
    req = request(),
  ): ReadonlyMap<Account['id'], readonly Pick<Entry, 'id'>[]> {
    const identity = req.header('X-Identity');
    if (identity === undefined) throw new Error('Identity header required by test relation');
    calls.push({ method: 'publicEntries', ids: accounts.map((account) => account.id), identity });
    return new Map(accounts.map(({ id }) => [id, [{ id: `entry-${id}` }]]));
  }
}

@Resolver()
class Entries {
  @ResolveMultiField()
  load(
    refs: readonly Pick<Entry, 'id'>[],
    req = request(),
  ): ReadonlyMap<Entry['id'], Pick<Entry, 'id' | 'title' | '$author'>> {
    const identity = req.header('X-Identity');
    if (identity === undefined) throw new Error('Identity header required by test provider');
    calls.push({ method: 'entries', ids: refs.map((ref) => ref.id), identity });
    return new Map(
      refs.map(({ id }) => [id, { id, title: id, $author: id.slice('entry-'.length) }]),
    );
  }

  @Relation()
  author(entry: Pick<Entry, '$author'>): Pick<Account, 'id'> {
    expect(Object.keys(entry)).toEqual(['$author']);
    return { id: entry.$author };
  }
}

@Resolver()
class Scores {
  @Query()
  scores(): readonly Pick<Score, 'id'>[] {
    return [{ id: 'a' }, { id: 'bb' }, { id: 'a' }];
  }

  @ResolveMultiField()
  async load(ref: Pick<Score, 'id'>, req = request()): Promise<Pick<Score, 'id' | 'value'>> {
    await Promise.resolve();
    const identity = req.header('X-Identity');
    if (identity === undefined) throw new Error('Identity header required by test provider');
    calls.push({ method: 'scores', ids: [ref.id], identity });
    return { id: ref.id, value: ref.id.length };
  }
}

const resolvers = [Accounts, Entries, Scores];
let generated: GeneratedGraphqlRuntime;
let resolversHash: string;

// TypeScript program construction uses the same budget as the codegen tests.
beforeAll(async () => {
  generated = await generateGraphqlRuntimeForResolvers(resolvers, {
    tsconfig,
  });
  resolversHash = await computeGraphqlPrebuiltHash('/graphql', resolvers);
}, 30_000);
beforeEach(() => {
  calls.length = 0;
});

const start = (contextMode: 'sync' | 'async') => {
  const prebuilt: ZeltPrebuilt = {
    version: 1,
    features: { graphql: { graphql: { runtime: generated, resolversHash } } },
  };
  return createApp([http({ children: [graphql({ path: '/graphql', resolvers })] })], {
    contextMode,
  }).createRuntime({ prebuilt });
};

describe('direct data typed as a model', () => {
  it('fails generation instead of renaming the direct output type', async () => {
    @Resolver()
    class DirectScores {
      @Query()
      directScore(): Score {
        return { id: 'standalone', value: 123 };
      }
    }

    await expect(
      generateGraphqlRuntimeForResolvers([...resolvers, DirectScores], {
        tsconfig,
      }),
    ).rejects.toThrow(/type name conflict: Score/);
  }, 30_000);
});

describe.each(['sync', 'async'] as const)('generated model endpoint (%s)', (mode) => {
  it('returns direct data beside model queries without loading models for that data', async () => {
    const running = await start(mode);
    try {
      const response = await running.http.request('/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: '{ health { status } snapshot { id items { label } note } }',
        }),
      });
      expect(await response.json()).toEqual({
        data: {
          health: { status: true },
          snapshot: { id: 'standalone', items: [{ label: 'ready' }], note: null },
        },
      });
      expect(calls).toEqual([]);
      expect(generated.modelFields?.['Query']?.['health']).toBeUndefined();
      expect(generated.modelFields?.['Query']?.['snapshot']).toBeUndefined();
    } finally {
      await running.shutdown();
    }
  });

  it('publishes a per-parent result for async batch fields and caches single providers', async () => {
    const running = await start(mode);
    try {
      const response = await running.http.request('/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Identity': 'one' },
        body: JSON.stringify({
          query: '{ accounts { first: labels second: labels } scores { value } }',
        }),
      });
      const labels = ['a', 'one', 'one'];
      expect(await response.json()).toEqual({
        data: {
          accounts: [
            { first: labels, second: labels },
            { first: null, second: null },
            { first: labels, second: labels },
          ],
          scores: [{ value: 1 }, { value: 2 }, { value: 1 }],
        },
      });
      expect(calls.filter((call) => call.method === 'labels')).toEqual([
        { method: 'labels', ids: ['a', 'b'], identity: 'one' },
      ]);
      expect(calls.filter((call) => call.method === 'scores').map((call) => call.ids)).toEqual([
        ['a'],
        ['bb'],
      ]);
      expect(generated.schemaSdl).toContain('labels: [String!]');
      expect(generated.schemaSdl).not.toContain('Map');
    } finally {
      await running.shutdown();
    }
  });
  it('resolves legal GraphQL names that also exist on Object.prototype', async () => {
    const running = await start(mode);
    try {
      const response = await running.http.request('/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Identity': 'one' },
        body: JSON.stringify({ query: '{ toString { constructor } }' }),
      });
      expect(await response.json()).toEqual({ data: { toString: { constructor: 'a' } } });
    } finally {
      await running.shutdown();
    }
  });
  it('lets queries answer null and reports ids without data at the field that needs them', async () => {
    const running = await start(mode);
    try {
      const send = async (query: string) => {
        const response = await running.http.request('/graphql', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Identity': 'one' },
          body: JSON.stringify({ query }),
        });
        return response.json();
      };
      expect(await send('{ missing { id } }')).toEqual({ data: { missing: null } });
      expect(await send('{ required: missingStrict { id } }')).toEqual({
        data: { required: { id: 'absent' } },
      });
      expect(await send('{ required: missingStrict { first } }')).toMatchObject({
        data: null,
        errors: [
          {
            message: 'internal server error',
            path: ['required', 'first'],
            extensions: { code: 'INTERNAL_ERROR' },
          },
        ],
      });
      expect(await send('{ unavailable { first } }')).toMatchObject({
        data: { unavailable: null },
        errors: [
          {
            message: 'internal server error',
            path: ['unavailable', 'first'],
            extensions: { code: 'INTERNAL_ERROR' },
          },
        ],
      });
    } finally {
      await running.shutdown();
    }
  });
  it('executes nested references with three batched acquisitions and shared authors', async () => {
    const running = await start(mode);
    try {
      const response = await running.http.request('/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Identity': 'one' },
        body: JSON.stringify({
          query:
            'query($skip: Boolean!) { accounts { label: name ...Entries } } fragment Entries on Account { publicEntries @skip(if: $skip) { title author { name } } }',
          variables: { skip: false },
        }),
      });
      expect(await response.json()).toEqual({
        data: {
          accounts: ['a', 'b', 'a'].map((id) => ({
            label: `${id} User:one`,
            publicEntries: [{ title: `entry-${id}`, author: { name: `${id} User:one` } }],
          })),
        },
      });
      expect(calls).toHaveLength(3);
      expect(calls).toEqual(
        expect.arrayContaining([
          { method: 'accounts', ids: ['a', 'b'], identity: 'one' },
          { method: 'publicEntries', ids: ['a', 'b'], identity: 'one' },
          { method: 'entries', ids: ['entry-a', 'entry-b'], identity: 'one' },
        ]),
      );
      expect(generated.schemaSdl).not.toContain('$');
      expect(generated.schemaSdl).toContain('author: Account!');
    } finally {
      await running.shutdown();
    }
  });

  it('keeps concurrent operation data isolated and does not execute skipped relations', async () => {
    const running = await start(mode);
    try {
      const responses = await Promise.all(
        ['one', 'two'].map((identity) =>
          running.http.request('/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Identity': identity },
            body: JSON.stringify({
              query: '{ accounts { name publicEntries @include(if: false) { id } } }',
            }),
          }),
        ),
      );
      for (const [index, response] of responses.entries()) {
        const identity = index === 0 ? 'one' : 'two';
        expect(await response.json()).toEqual({
          data: { accounts: ['a', 'b', 'a'].map((id) => ({ name: `${id} User:${identity}` })) },
        });
      }
      expect(calls).toHaveLength(2);
      expect(calls.map((call) => call.method)).toEqual(['accounts', 'accounts']);
      expect(new Set(calls.map((call) => call.identity))).toEqual(new Set(['one', 'two']));
    } finally {
      await running.shutdown();
    }
  });
});

it('executes a model query after the prebuilt artifact crosses the JSON boundary', async () => {
  const prebuilt: ZeltPrebuilt = JSON.parse(
    JSON.stringify({
      version: 1,
      features: { graphql: { graphql: { runtime: generated, resolversHash } } },
    }),
  );
  const running = await createApp([
    http({ children: [graphql({ path: '/graphql', resolvers })] }),
  ]).createRuntime({ prebuilt });
  try {
    const response = await running.http.request('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Identity': 'one' },
      body: JSON.stringify({ query: '{ scores { value } }' }),
    });
    expect(await response.json()).toEqual({
      data: {
        scores: [{ value: 1 }, { value: 2 }, { value: 1 }],
      },
    });
  } finally {
    await running.shutdown();
  }
});

it.each([
  ['accounts: [Account!]!', 'accounts: Account'],
  ['accounts: [Account!]!', 'accounts: [Entry!]!'],
  ['first: String!', 'first: Int!'],
  ['labels: [String!]', 'labels: String'],
])('rejects stale SDL when %s changes to %s', (before, after) => {
  expect(generated.schemaSdl).toContain(before);
  expect(() =>
    createGraphqlExecutor({
      runtime: { ...generated, schemaSdl: generated.schemaSdl.replace(before, after) },
      resolvers,
      resolveResolver: (resolver) => new resolver(),
    }),
  ).toThrow(/type mismatch/);
});

it('rejects undeclared model SDL fields before provider extras can be exposed', () => {
  expect(() =>
    createGraphqlExecutor({
      runtime: {
        ...generated,
        schemaSdl: generated.schemaSdl.replace(
          'first: String!',
          'first: String! legacySecret: String',
        ),
      },
      resolvers,
      resolveResolver: (resolver) => new resolver(),
    }),
  ).toThrow('Unexpected GraphQL model field: Account.legacySecret');
});
