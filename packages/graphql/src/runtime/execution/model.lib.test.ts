import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import type {
  GraphqlModelBinding,
  GraphqlModelFields,
  GraphqlModelProperty,
  GraphqlModels,
  GraphqlProvider,
} from '../model.types';
import { renderGraphqlModelProperty, renderGraphqlModelResult } from '../model.types';
import { validateModelGraph } from '../model-contract/main';
import { createGraphqlExecutor } from './main';
import { createGraphqlModelExecution } from './model.lib';

const binding = (method: string): GraphqlModelBinding => ({ resolver: 'Users', method });
const inputId = (value: unknown): string => {
  if (typeof value !== 'object' || value === null) throw new Error('Expected parent');
  const id: unknown = Reflect.get(value, 'id');
  if (typeof id !== 'string') throw new Error('Expected parent id');
  return id;
};
const byJson = (left: unknown, right: unknown): number =>
  JSON.stringify(left).localeCompare(JSON.stringify(right));
const provider = (
  method: string,
  mode: GraphqlProvider['mode'],
  dependencies: readonly string[],
  outputs: readonly string[] = [method],
): GraphqlProvider => ({
  invocation: binding(method),
  mode,
  dependencies,
  outputs,
});
const textProperty = (name: string): GraphqlModelProperty =>
  name.startsWith('$')
    ? {
        name,
        visibility: 'private',
      }
    : {
        name,
        optional: false,
        visibility: 'public',
        value: { type: { kind: 'scalar', name: 'string' }, nullable: false, undefinable: false },
      };
const idProperty: GraphqlModelProperty = {
  name: 'id',
  optional: false,
  visibility: 'public',
  value: { type: { kind: 'scalar', name: 'ID' }, nullable: false, undefinable: false },
};
const provide = provider('provide', 'batch', ['id'], ['name', '$friend']);
const labelProvider = provider('label', 'single', ['name']);
const properties = [
  idProperty,
  textProperty('name'),
  textProperty('$friend'),
  textProperty('label'),
];
const userModels = (
  providers: readonly GraphqlProvider[],
  fields: readonly GraphqlModelProperty[] = properties,
) =>
  ({
    User: { kind: 'grouped', providers, properties: fields },
  }) satisfies GraphqlModels;
const models = userModels([provide, labelProvider]);
const modelFields: GraphqlModelFields = {
  User: {
    friend: {
      kind: 'relation',
      invocation: binding('friend'),
      mode: 'single',
      dependencies: ['$friend'],
      target: 'User',
      shape: { kind: 'one', nullable: true },
    },
    peers: {
      kind: 'relation',
      invocation: binding('peers'),
      mode: 'batch',
      dependencies: ['id'],
      target: 'User',
      shape: { kind: 'many', nullable: false, itemNullable: false },
    },
  },
};
class Users {}
const fixtureSchema = (models: GraphqlModels, relations: GraphqlModelFields): string => {
  const properties = models['User']?.properties ?? [];
  const fields = properties.flatMap((p) =>
    p.visibility === 'public' ? [`${p.name}: ${renderGraphqlModelProperty(p)}`] : [],
  );
  for (const [name, field] of Object.entries(relations['User'] ?? {}))
    fields.push(`${name}: ${renderGraphqlModelResult(field.target, field.shape)}`);
  return `type Query { users: [User]!, user: User }
    type User { ${fields.join(' ')} }`;
};
type Invocation = { readonly method: string; readonly positional: readonly unknown[] };
const graphOf = (models: GraphqlModels, fields: GraphqlModelFields) => {
  const result = validateModelGraph(models, fields);
  if (result.kind === 'rejected') throw new Error(result.reason);
  return result.value;
};
const fixture = (
  overrides: Readonly<Record<string, (positional: readonly unknown[]) => unknown>> = {},
  definitions: GraphqlModels = models,
  fieldDefinitions: GraphqlModelFields = modelFields,
  userMethod = 'user',
) => {
  const calls: Invocation[] = [];
  const methods: Readonly<Record<string, (positional: readonly unknown[]) => unknown>> = {
    users: () => [{ id: 'a', ignored: true }, { id: 'b' }, { id: 'a' }],
    provide: (positional) => {
      const refs = positional[0];
      if (!Array.isArray(refs)) throw new Error('Expected provider refs');
      return new Map(
        refs.map((ref: unknown) => {
          const id = inputId(ref);
          return [id, { id, name: `User ${id}`, $friend: id === 'a' ? 'b' : 'a' }];
        }),
      );
    },
    label: (positional) => ({ label: JSON.stringify(positional[0]) }),
    friend: (positional) => {
      const parent = positional[0];
      return {
        id:
          typeof parent === 'object' && parent !== null
            ? Reflect.get(parent, '$friend')
            : undefined,
      };
    },
    peers: (positional) => {
      const refs = positional[0];
      if (!Array.isArray(refs)) throw new Error('Expected relation refs');
      return new Map(
        refs.map((ref: unknown) => {
          const id = inputId(ref);
          return [id, [{ id: 'a' }, { id: 'a' }]];
        }),
      );
    },
    ...overrides,
  };
  const resolver = Object.fromEntries(
    Object.entries(methods).map(([method, run]) => [
      method,
      (...positional: unknown[]) => {
        calls.push({ method, positional });
        return run(positional);
      },
    ]),
  );
  const request = createGraphqlExecutor({
    resolvers: [Users],
    resolveResolver: () => resolver,
    runtime: {
      schemaSdl: fixtureSchema(definitions, fieldDefinitions),
      bindings: { Query: { user: binding(userMethod), users: binding('users') } },
      referenceTypes: { 'Query.user': 'User', 'Query.users': '[User]!' },
      models: definitions,
      modelFields: fieldDefinitions,
    },
  });
  const execute = (query: string) => request({ query });
  return { calls, execute };
};

const resolverModes = [
  { mode: 'single', asynchronous: false },
  { mode: 'single', asynchronous: true },
  { mode: 'batch', asynchronous: false },
  { mode: 'batch', asynchronous: true },
] as const;

describe('model execution contracts', () => {
  it.each([0, 1, -1, 0.5, Number.MAX_SAFE_INTEGER, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects numeric model ID %s before resolving any fields',
    async (id) => {
      const { execute, calls } = fixture({ users: () => [{ id }] });
      const result = await execute('{ users { name } }');
      expect(result.data?.['users']).toEqual([null]);
      expect(result.errors?.map(({ message, path }) => ({ message, path }))).toEqual([
        { message: 'GraphQL model reference must have a string id', path: ['users', 0] },
      ]);
      expect(calls.map(({ method }) => method)).toEqual(['users']);
    },
  );

  it('resolves identity models from the reference id without invoking a provider', async () => {
    const definitions: GraphqlModels = { User: { kind: 'identity', properties: [idProperty] } };
    const { execute, calls } = fixture({}, definitions, {});
    expect(await execute('{ users { id } }')).toEqual({
      data: { users: ['a', 'b', 'a'].map((id) => ({ id })) },
    });
    expect(calls.map((call) => call.method)).toEqual(['users']);
  });

  it('preserves absent dependencies separately from explicit undefined', async () => {
    const definitions = userModels(
      [
        { ...provide, outputs: [...provide.outputs, 'nickname'] },
        { ...labelProvider, dependencies: ['nickname'] },
      ],
      [
        ...properties,
        {
          name: 'nickname',
          optional: true,
          visibility: 'public',
          value: { nullable: false, undefinable: true, type: { kind: 'scalar', name: 'string' } },
        },
      ],
    );
    const { execute } = fixture(
      {
        users: () => [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
        provide: () =>
          new Map([
            ['a', { id: 'a', name: 'A', $friend: 'a' }],
            ['b', { id: 'b', name: 'B', $friend: 'b', nickname: undefined }],
            ['c', { id: 'c', name: 'C', $friend: 'c', nickname: 'Ada' }],
          ]),
        label: ([parent]) => {
          if (typeof parent !== 'object' || parent === null) throw new Error('Expected parent');
          if (!('nickname' in parent)) return { label: 'MISSING' };
          return {
            label:
              typeof parent.nickname === 'string' ? parent.nickname.toUpperCase() : 'UNDEFINED',
          };
        },
      },
      definitions,
    );
    expect(await execute('{ users { label } }')).toEqual({
      data: { users: [{ label: 'MISSING' }, { label: 'UNDEFINED' }, { label: 'ADA' }] },
    });
  });
  it('hydrates a single Query reference without reading an extra then getter', async () => {
    // oxlint-disable-next-line unicorn/no-thenable -- Regression fixture: reference extras must not be assimilated.
    const ref = Object.defineProperty({ id: 'a' }, 'then', {
      get() {
        throw new Error('Reference then must not be read');
      },
    });
    const { execute } = fixture({ user: () => ref });
    expect(await execute('{ user { id } }')).toEqual({ data: { user: { id: 'a' } } });
  });

  it.each([
    { mode: 'single', asynchronous: false },
    { mode: 'batch', asynchronous: false },
    { mode: 'batch', asynchronous: true },
  ] as const)(
    'hydrates $mode relation references without reading extra then getters (async=$asynchronous)',
    async ({ mode, asynchronous }) => {
      // oxlint-disable-next-line unicorn/no-thenable -- Regression fixture: reference extras must not be assimilated.
      const ref = Object.defineProperty({ id: 'a' }, 'then', {
        enumerable: true,
        get() {
          throw new Error('Relation reference then must not be read');
        },
      });
      const fields: GraphqlModelFields = {
        ...modelFields,
        User: {
          ...modelFields['User'],
          friend: {
            kind: 'relation',
            invocation: binding('friend'),
            mode,
            dependencies: ['id'],
            target: 'User',
            shape: { kind: 'one', nullable: true },
          },
        },
      };
      const { execute } = fixture(
        {
          friend: () => {
            const value =
              mode === 'single'
                ? ref
                : new Map([
                    ['a', ref],
                    ['b', ref],
                  ]);
            return asynchronous ? Promise.resolve(value) : value;
          },
        },
        models,
        fields,
      );
      expect(await execute('{ users { friend { id } } }')).toEqual({
        data: {
          users: [{ friend: { id: 'a' } }, { friend: { id: 'a' } }, { friend: { id: 'a' } }],
        },
      });
    },
  );
  it.each(resolverModes)(
    'executes $mode providers independently of async=$asynchronous and caches IDs',
    async ({ mode, asynchronous }) => {
      const definitions = userModels([{ ...provide, mode }, labelProvider]);
      const { execute, calls } = fixture(
        {
          provide: ([input]) => {
            const refs = mode === 'batch' && Array.isArray(input) ? input : [input];
            const rows = refs.map((ref: unknown) => {
              const id = inputId(ref);
              return { id, name: id, $friend: id };
            });
            const value = mode === 'batch' ? new Map(rows.map((row) => [row.id, row])) : rows[0];
            return asynchronous ? Promise.resolve(value) : value;
          },
        },
        definitions,
      );
      const result = await execute('{ users { id friend { id } } }');
      expect(result.errors).toBeUndefined();
      expect(result.data?.['users']).toEqual(['a', 'b', 'a'].map((id) => ({ id, friend: { id } })));
      expect(calls.filter((call) => call.method === 'provide')).toHaveLength(
        mode === 'batch' ? 1 : 2,
      );
      await execute('{ users { name } }');
      expect(calls.filter((call) => call.method === 'provide')).toHaveLength(
        mode === 'batch' ? 2 : 4,
      );
    },
  );

  it.each(resolverModes)(
    'executes $mode dependent providers independently of async=$asynchronous',
    async ({ mode, asynchronous }) => {
      const definitions = userModels([provide, provider('label', mode, ['id', 'name'])]);
      const { execute, calls } = fixture(
        {
          label: ([input]) => {
            const refs = mode === 'batch' && Array.isArray(input) ? input : [input];
            const values = refs.map(
              (ref: unknown) => [inputId(ref), { label: `Computed ${inputId(ref)}` }] as const,
            );
            const value = mode === 'batch' ? new Map(values) : values[0]?.[1];
            return asynchronous ? Promise.resolve(value) : value;
          },
        },
        definitions,
      );
      const result = await execute('{ users { label other: label } }');
      expect(result.errors).toBeUndefined();
      expect(result.data?.['users']).toEqual(
        ['a', 'b', 'a'].map((id) => ({ label: `Computed ${id}`, other: `Computed ${id}` })),
      );
      const labelCalls = calls.filter((call) => call.method === 'label');
      expect(labelCalls).toHaveLength(mode === 'batch' ? 1 : 2);
      if (mode === 'batch')
        expect(labelCalls[0]?.positional).toEqual([
          [
            { id: 'a', name: 'User a' },
            { id: 'b', name: 'User b' },
          ],
        ]);
      await execute('{ users { label other: label } }');
      expect(calls.filter((call) => call.method === 'label')).toHaveLength(
        mode === 'batch' ? 2 : 4,
      );
    },
  );

  it('isolates single-provider failures and reports ids without data as errors', async () => {
    const definitions = userModels([{ ...provide, mode: 'single' }, labelProvider]);
    const { execute, calls } = fixture(
      {
        provide: async ([ref]) => {
          const id = inputId(ref);
          if (id === 'b') throw new Error('Provider failed');
          return null;
        },
      },
      definitions,
    );
    const result = await execute('{ users { name } }');
    expect(result.data?.['users']).toEqual([null, null, null]);
    // Duplicate ids share one pending value, so their errors settle in no fixed order.
    expect(result.errors?.map((error) => [error.path, error.message]).sort(byJson)).toEqual([
      [['users', 0, 'name'], 'GraphQL provider returned no data for a requested User id'],
      [['users', 1, 'name'], 'Provider failed'],
      [['users', 2, 'name'], 'GraphQL provider returned no data for a requested User id'],
    ]);
    expect(calls.filter((call) => call.method === 'provide')).toHaveLength(2);
  });

  it.each(resolverModes)(
    'executes nullable $mode relations independently of async=$asynchronous',
    async ({ mode, asynchronous }) => {
      const fields: GraphqlModelFields = {
        ...modelFields,
        User: {
          ...modelFields['User'],
          friend: {
            kind: 'relation',
            invocation: binding('friend'),
            mode,
            dependencies: ['id', '$friend'],
            target: 'User',
            shape: { kind: 'one', nullable: true },
          },
        },
      };
      const { execute, calls } = fixture(
        {
          friend: ([input]) => {
            const refs = mode === 'batch' && Array.isArray(input) ? input : [input];
            const values = refs.map(
              (ref: unknown) => [inputId(ref), inputId(ref) === 'a' ? null : { id: 'a' }] as const,
            );
            const value = mode === 'batch' ? new Map(values) : values[0]?.[1];
            return asynchronous ? Promise.resolve(value) : value;
          },
        },
        models,
        fields,
      );
      const result = await execute('{ users { id friend { id } } }');
      expect(result.errors).toBeUndefined();
      expect(result.data?.['users']).toEqual([
        { id: 'a', friend: null },
        { id: 'b', friend: { id: 'a' } },
        { id: 'a', friend: null },
      ]);
      expect(calls.filter((call) => call.method === 'friend')).toHaveLength(
        mode === 'batch' ? 1 : 2,
      );
    },
  );

  it.each(['single', 'batch'] as const)(
    'propagates %s relation I/O failures at the relation path',
    async (mode) => {
      const fields: GraphqlModelFields = {
        ...modelFields,
        User: {
          ...modelFields['User'],
          friend: {
            kind: 'relation',
            invocation: binding('friend'),
            mode,
            dependencies: ['id'],
            target: 'User',
            shape: { kind: 'one', nullable: true },
          },
        },
      };
      const { execute } = fixture(
        {
          friend: async () => {
            throw new Error('Relation failed');
          },
        },
        models,
        fields,
      );
      const result = await execute('{ users { id friend { id } } }');
      expect(result.data?.['users']).toEqual(['a', 'b', 'a'].map((id) => ({ id, friend: null })));
      expect(result.errors?.map((error) => error.path).sort(byJson)).toEqual([
        ['users', 0, 'friend'],
        ['users', 1, 'friend'],
        ['users', 2, 'friend'],
      ]);
    },
  );

  it.each(
    ['provide', 'peers', 'label'].flatMap((method) =>
      ['local', 'foreign'].map((realm) => ({ method, realm })),
    ),
  )('rejects and observes all $realm promised $method Map values', async ({ method, realm }) => {
    const rejected = (message: string): unknown =>
      realm === 'foreign'
        ? runInNewContext('Promise.reject(new Error(message))', { message })
        : Promise.reject(new Error(message));
    const definitions = userModels([provide, provider('label', 'batch', ['id'])]);
    const { execute } = fixture(
      {
        [method]: () =>
          new Map([
            ['a', rejected('Invalid Map value A')],
            ['b', rejected('Invalid Map value B')],
          ]),
      },
      definitions,
    );
    const result = await execute('{ users { id name peers { id } label } }');
    expect(
      result.errors?.some((error) => error.message.includes('Map values must not be Promises')),
    ).toBe(true);
  });

  it.each(['single', 'batch'] as const)(
    'preserves nullable %s provider results and exception paths',
    async (mode) => {
      const definitions = userModels(
        [provide, labelProvider, provider('maybeLabel', mode, ['id'])],
        [
          ...properties,
          {
            name: 'maybeLabel',
            optional: false,
            visibility: 'public',
            value: { nullable: true, undefinable: false, type: { kind: 'scalar', name: 'string' } },
          },
        ],
      );
      const nullable = fixture(
        {
          maybeLabel: () =>
            mode === 'batch'
              ? Promise.resolve(
                  new Map([
                    ['a', { maybeLabel: null }],
                    ['b', { maybeLabel: null }],
                  ]),
                )
              : Promise.resolve({ maybeLabel: null }),
        },
        definitions,
      );
      const successful = await nullable.execute('{ users { maybeLabel } }');
      expect(successful.errors).toBeUndefined();
      const rows = [{ maybeLabel: null }, { maybeLabel: null }, { maybeLabel: null }];
      expect(successful.data?.['users']).toEqual(rows);
      const failure = fixture(
        {
          maybeLabel: async () => {
            throw new Error('Computed failed');
          },
        },
        definitions,
      );
      const result = await failure.execute('{ users { maybeLabel } }');
      expect(result.data?.['users']).toEqual(rows);
      expect(result.errors?.map((error) => error.path).sort(byJson)).toEqual([
        ['users', 0, 'maybeLabel'],
        ['users', 1, 'maybeLabel'],
        ['users', 2, 'maybeLabel'],
      ]);
    },
  );

  it('validates provider batch Map completeness and rejects promised Map values', async () => {
    const definitions = userModels([provide, provider('label', 'batch', ['id'])]);
    for (const value of [
      new Map([['a', { label: 'A' }]]),
      new Map([
        ['a', Promise.resolve({ label: 'A' })],
        ['b', Promise.resolve({ label: 'B' })],
      ]),
    ]) {
      const { execute } = fixture({ label: () => value }, definitions);
      const result = await execute('{ users { label } }');
      expect(result.errors).toHaveLength(3);
    }
    const extra = new Map([
      ['a', { label: 'A' }],
      ['b', { label: 'B' }],
      ['unrequested', { label: 'C' }],
    ]);
    const { execute } = fixture({ label: () => extra }, definitions);
    const result = await execute('{ users { label } }');
    expect(result.errors).toBeUndefined();
  });
  it('leaves private properties untouched when only a public field is selected', async () => {
    const row = new Proxy(
      { name: 'Ada' },
      {
        has(target, key) {
          if (key === '$friend') throw new Error('unexpected dependency lookup');
          return Reflect.has(target, key);
        },
      },
    );
    const { execute } = fixture({
      users: () => [{ id: 'a' }],
      provide: () => new Map([['a', row]]),
    });
    expect(await execute('{ users { name } }')).toEqual({ data: { users: [{ name: 'Ada' }] } });
  });

  it.each([{}, { $friend: undefined }, { $friend: null }])(
    'preserves the presence and value of private dependencies: %j',
    async (supplied) => {
      const definitions = userModels(
        [
          { ...provide, outputs: ['$friend'] },
          { ...labelProvider, dependencies: ['$friend'] },
        ],
        [idProperty, { name: '$friend', visibility: 'private' }, textProperty('label')],
      );
      const { execute } = fixture(
        {
          label: ([row]) => {
            if (row === null || typeof row !== 'object') throw new Error('missing row');
            expect(Object.entries(row)).toStrictEqual(Object.entries(supplied));
            expect(typeof Reflect.get(row, 'hasOwnProperty')).toBe('function');
            return { label: 'ok' };
          },
          users: () => [{ id: 'a' }],
          provide: () => new Map([['a', { id: 'a', ...supplied }]]),
        },
        definitions,
      );
      const result = await execute('{ users { label } }');
      expect(result.errors).toBeUndefined();
    },
  );
  it('consumes only id from references without reading unrelated getters', async () => {
    const ref = Object.defineProperty({ id: 'a' }, 'ignored', {
      enumerable: true,
      get() {
        throw new Error('Reference extras must not be read');
      },
    });
    const { execute } = fixture({ users: () => [ref] });
    expect(await execute('{ users { id } }')).toEqual({ data: { users: [{ id: 'a' }] } });
  });
  it('batches providers, preserves root duplicates and reuses nested identities only within a root field', async () => {
    const { execute, calls } = fixture();
    const result = await execute('{ users { id friend { id } peers { id } } }');
    expect(result.errors).toBeUndefined();
    expect(result.data?.['users']).toEqual([
      { id: 'a', friend: { id: 'b' }, peers: [{ id: 'a' }, { id: 'a' }] },
      { id: 'b', friend: { id: 'a' }, peers: [{ id: 'a' }, { id: 'a' }] },
      { id: 'a', friend: { id: 'b' }, peers: [{ id: 'a' }, { id: 'a' }] },
    ]);
    expect(calls.filter((call) => call.method === 'provide')).toEqual([
      { method: 'provide', positional: [[{ id: 'a' }, { id: 'b' }]] },
    ]);
    expect(calls.filter((call) => call.method === 'peers')).toHaveLength(1);
    await execute('{ users { name } }');
    expect(calls.filter((call) => call.method === 'provide')).toHaveLength(2);
  });

  it('batches identical IDs separately for each query root response key', async () => {
    const { execute, calls } = fixture();
    const result = await execute('{ a:users{name} a:users{label} b:users{name} }');
    expect(result.errors).toBeUndefined();
    expect(calls.filter((call) => call.method === 'provide')).toHaveLength(2);
  });

  it('projects provider dependencies and honors effective fragment and directive selections', async () => {
    const { execute, calls } = fixture();
    const result = await execute(
      'query { users { ...Name label @skip(if: true) friend @include(if: false) { id } } } fragment Name on User { alias: label }',
    );
    expect(result.errors).toBeUndefined();
    expect(result.data?.['users']).toEqual([
      { alias: '{"name":"User a"}' },
      { alias: '{"name":"User b"}' },
      { alias: '{"name":"User a"}' },
    ]);
    expect(calls.some((call) => call.method === 'friend' || call.method === 'peers')).toBe(false);
  });

  it('does not load empty lists', async () => {
    const { execute, calls } = fixture({ users: () => [] });
    expect(await execute('{ users { id } }')).toEqual({ data: { users: [] } });
    expect(calls.map((call) => call.method)).toEqual(['users']);
  });

  it('loads only newly discovered IDs in later nesting stages', async () => {
    const { execute, calls } = fixture({ friend: () => ({ id: 'c' }) });
    const result = await execute('{ users { friend { id friend { id } } } }');
    expect(result.errors).toBeUndefined();
    expect(calls.filter((call) => call.method === 'provide')).toEqual([
      { method: 'provide', positional: [[{ id: 'a' }, { id: 'b' }]] },
      { method: 'provide', positional: [[{ id: 'c' }]] },
    ]);
  });

  it('keeps identical IDs in different model caches independent', async () => {
    const calls: string[] = [];
    const execution = createGraphqlModelExecution({
      graph: graphOf(
        {
          User: models.User,
          Other: {
            kind: 'grouped',
            providers: [provider('otherProvider', 'batch', ['id'], ['name'])],
            properties: models.User.properties.slice(0, 2),
          },
        },
        {},
      ),
      invoke: async (selected) => {
        calls.push(selected.method);
        if (selected.method === 'provide')
          return { value: new Map([['a', { id: 'a', name: 'A', $friend: 'a' }]]) };
        if (selected.method === 'otherProvider')
          return { value: new Map([['a', { id: 'a', name: 'Other' }]]) };
        return { value: { id: 'a' } };
      },
    });
    const names = await Promise.all([
      execution.resolveField('User', 'name', { id: 'a' }, {}),
      execution.resolveField('Other', 'name', { id: 'a' }, {}),
    ]);
    expect(names.map(({ value }) => value)).toEqual(['A', 'Other']);
    expect(calls).toContain('provide');
    expect(calls).toContain('otherProvider');
  });

  it('preserves nullable references and reports element and missing-data failures at their paths', async () => {
    const { execute } = fixture({
      users: () => [{ id: 'a' }, null, { id: 'absent' }, { invalid: true }],
      provide: () =>
        new Map([
          ['a', { id: 'a', name: 'A', $friend: 'a' }],
          ['absent', null],
        ]),
    });
    const result = await execute('{ users { id name } }');
    expect(result.data?.['users']).toEqual([{ id: 'a', name: 'A' }, null, null, null]);
    expect(result.errors?.map((error) => error.path).sort(byJson)).toEqual([
      ['users', 2, 'name'],
      ['users', 3],
    ]);
  });

  it('resolves a provider dependency on another provider once per id', async () => {
    const definitions = userModels(
      [provide, labelProvider, provider('shout', 'single', ['label'])],
      [...properties, textProperty('shout')],
    );
    const { execute, calls } = fixture(
      {
        label: ([input]) => ({ label: `label of ${String(Reflect.get(Object(input), 'name'))}` }),
        shout: ([input]) => ({ shout: String(Reflect.get(Object(input), 'label')).toUpperCase() }),
      },
      definitions,
    );
    const result = await execute('{ users { shout label } }');
    expect(result.errors).toBeUndefined();
    expect(result.data?.['users']).toEqual(
      ['a', 'b', 'a'].map((id) => ({
        shout: `LABEL OF USER ${id.toUpperCase()}`,
        label: `label of User ${id}`,
      })),
    );
    expect(calls.map((call) => call.method).sort()).toEqual([
      'label',
      'label',
      'provide',
      'shout',
      'shout',
      'users',
    ]);
  });

  it('accepts provider rows without id and still rejects a mismatched one', async () => {
    const { execute } = fixture({
      provide: () =>
        new Map([
          ['a', { name: 'A', $friend: 'a' }],
          ['b', { id: 'other', name: 'B', $friend: 'b' }],
        ]),
    });
    const result = await execute('{ users { id name } }');
    expect(result.data?.['users']).toEqual([{ id: 'a', name: 'A' }, null, { id: 'a', name: 'A' }]);
    expect(result.errors?.map((error) => [error.path, error.message])).toEqual([
      [['users', 1, 'name'], 'GraphQL provider returned a mismatched id for User'],
    ]);
  });

  it('does not call the provider when only ids are selected', async () => {
    const { execute, calls } = fixture({
      provide: () => {
        throw new Error('Provider must not be called');
      },
    });
    const result = await execute('{ users { id friend: peers { id } } }');
    expect(result.errors).toBeUndefined();
    expect(calls.map((call) => call.method)).toEqual(['users', 'peers']);
  });

  it('ignores provider Map keys beyond the requested ids', async () => {
    const { execute } = fixture({
      provide: () =>
        new Map([
          ['a', { id: 'a', name: 'A', $friend: 'a' }],
          ['b', { id: 'b', name: 'B', $friend: 'b' }],
          ['unrequested', null],
        ]),
    });
    const result = await execute('{ users { name } }');
    expect(result.errors).toBeUndefined();
  });

  it.each([
    ['missing key', () => new Map([['a', null]])],
    [
      'wrong id',
      () =>
        new Map([
          ['a', { id: 'wrong', name: 'A', $friend: 'b' }],
          ['b', null],
        ]),
    ],
    [
      'acquisition failure',
      () => {
        throw new Error('Database unavailable');
      },
    ],
  ])('reports provider %s rather than converting failures to absence', async (_name, provide) => {
    const { execute } = fixture({ provide });
    const result = await execute('{ users { name } }');
    expect(result.errors?.length).toBeGreaterThan(0);
    expect(result.data?.['users']).toEqual([null, null, null]);
  });

  it('awaits asynchronous single dependent providers', async () => {
    const { execute } = fixture({ label: () => Promise.resolve({ label: 'computed' }) });
    const result = await execute('{ users { label } }');
    expect(result.errors).toBeUndefined();
    expect(result.data?.['users']).toEqual([
      { label: 'computed' },
      { label: 'computed' },
      { label: 'computed' },
    ]);
  });

  it('awaits Promise-compatible values across realms without relying on instanceof', async () => {
    const references: unknown = runInNewContext('Promise.resolve([{ id: "a" }])');
    const friend: unknown = runInNewContext('Promise.resolve({ id: "b" })');
    const label: unknown = runInNewContext('Promise.resolve({ label:"computed" })');
    const { execute } = fixture({
      users: () => references,
      friend: () => friend,
      label: () => label,
    });
    expect(await execute('{ users { label friend { id } } }')).toEqual({
      data: { users: [{ label: 'computed', friend: { id: 'b' } }] },
    });
  });

  it('awaits asynchronous queries, providers, single and batch relations independently', async () => {
    const { execute, calls } = fixture({
      users: async () => [{ id: 'a' }, { id: 'b' }],
      provide: async () =>
        new Map([
          ['a', { id: 'a', name: 'A', $friend: 'b' }],
          ['b', { id: 'b', name: 'B', $friend: 'a' }],
        ]),
      friend: async () => ({ id: 'a' }),
      peers: async () =>
        new Map([
          ['a', [{ id: 'b' }]],
          ['b', []],
        ]),
    });
    const result = await execute('{ users { friend { id } peers { id } } }');
    expect(result.errors).toBeUndefined();
    expect(result.data?.['users']).toEqual([
      { friend: { id: 'a' }, peers: [{ id: 'b' }] },
      { friend: { id: 'a' }, peers: [] },
    ]);
    expect(calls.filter((call) => call.method === 'provide')).toHaveLength(1);
    expect(calls.filter((call) => call.method === 'peers')).toHaveLength(1);
    expect(calls.filter((call) => call.method === 'friend')).toHaveLength(2);
  });

  it('propagates rejected provider I/O with field paths', async () => {
    const { execute } = fixture({ label: () => Promise.reject(new Error('Computed I/O failed')) });
    const result = await execute('{ users { label } }');
    expect(result.errors?.map((error) => error.path).sort(byJson)).toEqual([
      ['users', 0, 'label'],
      ['users', 1, 'label'],
      ['users', 2, 'label'],
    ]);
    expect(result.errors?.every((error) => error.message === 'Computed I/O failed')).toBe(true);
  });

  it('applies GraphQL nullability to sparse reference list entries', async () => {
    const { execute } = fixture({
      users: () => {
        const references: unknown[] = [];
        references.length = 2;
        return references;
      },
    });
    const result = await execute('{ users { id } }');
    expect(result.data?.['users']).toEqual([null, null]);
    expect(result.errors).toBeUndefined();
  });

  it('reports incomplete relation Maps and missing non-null targets', async () => {
    const incomplete = fixture({ peers: () => new Map() });
    const result = await incomplete.execute('{ users { peers { id } } }');
    expect(result.errors?.length).toBe(3);
    const missing = fixture({
      peers: () =>
        new Map([
          ['a', [null]],
          ['b', []],
        ]),
    });
    const absent = await missing.execute('{ users { peers { id } } }');
    expect(absent.errors?.map((error) => error.path)).toEqual([
      ['users', 0, 'peers', 0],
      ['users', 2, 'peers', 0],
    ]);
  });
});

it('accepts native batch Maps from other realms', async () => {
  const { execute } = fixture({
    provide: () =>
      runInNewContext('new Map(["a", "b"].map(id => [id, { id, name: id, $friend: id }]))'),
    peers: () => runInNewContext('new Map(["a", "b"].map(id => [id, []]))'),
  });
  const result = await execute('{ users { name peers { id } } }');
  expect(result.errors).toBeUndefined();
  expect(result.data?.['users']).toEqual(['a', 'b', 'a'].map((name) => ({ name, peers: [] })));
});

it('preserves declared prototype getters before validating provider rows', async () => {
  class Row {
    constructor(readonly id: string) {}
    get name(): string {
      return this.id.toUpperCase();
    }
    get $friend(): string {
      return this.id;
    }
  }
  const { execute } = fixture({
    provide: () => new Map(['a', 'b'].map((id) => [id, new Row(id)])),
  });
  const result = await execute('{ users { name label friend { id } } }');
  expect(result.errors).toBeUndefined();
  expect(result.data?.['users']).toEqual(
    ['a', 'b', 'a'].map((id) => ({
      name: id.toUpperCase(),
      label: JSON.stringify({ name: id.toUpperCase() }),
      friend: { id },
    })),
  );
});

it.each(['single', 'batch'] as const)(
  'reads only declared outputs and the id of a %s provider row',
  async (mode) => {
    const definitions = userModels([{ ...provide, mode }, labelProvider]);
    const row = {
      name: 'Alice',
      $friend: 'b',
      get label(): string {
        throw new Error('Another provider owns label');
      },
      get extra(): string {
        throw new Error('Unrelated property accessed');
      },
    };
    // oxlint-disable-next-line unicorn/no-thenable -- A sync provider row must not be awaited.
    Object.defineProperty(row, 'then', {
      get() {
        throw new Error('Not a promise');
      },
    });
    const { execute } = fixture(
      {
        users: () => [{ id: 'a' }],
        provide: () => (mode === 'single' ? row : new Map([['a', row]])),
      },
      definitions,
    );
    expect(await execute('{users{name label}}')).toEqual({
      data: { users: [{ name: 'Alice', label: '{"name":"Alice"}' }] },
    });
  },
);

it('checks an inherited id even when omitted from declared outputs', async () => {
  class Row {
    get id() {
      return 'other';
    }
    readonly name = 'Alice';
    readonly $friend = 'b';
  }
  const { execute } = fixture({
    users: () => [{ id: 'a' }],
    provide: () => new Map([['a', new Row()]]),
  });
  expect((await execute('{users{name}}')).errors?.[0]?.message).toContain('mismatched id');
});

it('resolves a query and relation using their declared invocations when names differ', async () => {
  const fields: GraphqlModelFields = {
    User: {
      friend: {
        kind: 'relation',
        invocation: binding('closest'),
        mode: 'single',
        dependencies: ['id'],
        target: 'User',
        shape: { kind: 'one', nullable: true },
      },
    },
  };
  const { execute } = fixture(
    { viewer: () => ({ id: 'viewer' }), closest: () => ({ id: 'other' }) },
    models,
    fields,
    'viewer',
  );
  expect(await execute('{ user { id friend { id } } }')).toEqual({
    data: { user: { id: 'viewer', friend: { id: 'other' } } },
  });
});

it('observes a rejected provider promise even if the prebuilt records a sync result', async () => {
  const definitions = userModels([
    provide,
    { ...labelProvider, invocation: { ...labelProvider.invocation, resultMode: 'sync' } },
  ]);
  const { execute } = fixture(
    {
      users: () => [{ id: 'a' }],
      label: async () => {
        throw new Error('failed load');
      },
    },
    definitions,
  );
  const result = await execute('{users{label}}');
  expect(result.errors?.[0]?.message).toBe('failed load');
});

it.each([
  [{}, 'undefined'],
  [{ __proto__: null }, 'undefined'],
  [new (class Row {})(), 'undefined'],
  [{ constructor: 'supplied' }, 'function'],
  [{ __proto__: { constructor: 'Desk' } }, 'string'],
] as const)(
  'preserves supplied properties and does not invent missing inherited names: %j',
  async (source, expected) => {
    const models = userModels(
      [
        provider('load', 'single', ['id'], ['constructor']),
        provider('label', 'single', ['constructor']),
      ],
      [
        idProperty,
        {
          name: 'constructor',
          visibility: 'public',
          optional: true,
          value: { type: { kind: 'scalar', name: 'string' }, nullable: false, undefinable: false },
        },
        textProperty('label'),
      ],
    );
    const { execute } = fixture(
      {
        users: () => [{ id: '1' }],
        load: () => source,
        label: ([row]) => {
          const input = Object(row);
          const key =
            Reflect.get(input, 'constructor') === 'supplied' ? 'hasOwnProperty' : 'constructor';
          return { label: typeof Reflect.get(input, key) };
        },
      },
      models,
      {},
    );
    expect(await execute('{users{label}}')).toEqual({ data: { users: [{ label: expected }] } });
  },
);
it('executes a deep acyclic chain without synchronous recursion', async () => {
  const fields = Array.from({ length: 4000 }, (_, i) => `f${i}`);
  const models = userModels(
    fields.map((field, i) => provider(field, 'single', [fields[i - 1] ?? 'id'])),
    [idProperty, ...fields.map(textProperty)],
  );
  const execution = createGraphqlModelExecution({
    graph: graphOf(models, {}),
    invoke: async ({ method }, [row]) => ({
      value: {
        [method]: String(Reflect.get(Object(row), fields[Number(method.slice(1)) - 1] ?? 'id')),
      },
    }),
  });
  expect(await execution.resolveField('User', 'f3999', { id: '1' }, {})).toEqual({ value: '1' });
});

it.each(['friend', 'name'])('rejects prebuilt model field arguments on %s', (key) => {
  const schemaSdl = fixtureSchema(models, modelFields).replace(`${key}:`, `${key}(limit:Int):`);
  expect(() =>
    createGraphqlExecutor({
      resolvers: [Users],
      resolveResolver: () => new Users(),
      runtime: {
        schemaSdl,
        bindings: { Query: { users: binding('users'), user: binding('user') } },
        models,
        modelFields,
        referenceTypes: { 'Query.users': '[User]!', 'Query.user': 'User' },
      },
    }),
  ).toThrow(`User.${key} cannot have arguments`);
});
