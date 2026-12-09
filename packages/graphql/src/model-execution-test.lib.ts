import type { GraphqlModelBinding, GraphqlModelFields, GraphqlModels } from './graphql-model.types';
import { renderGraphqlModelField, renderGraphqlModelProperty } from './graphql-model-shape.lib';
import { createGraphqlExecution } from './graphql-runtime.lib';
import type { GeneratedGraphqlBinding } from './graphql-runtime-manifest.lib';

type Invocation = {
  readonly method: string;
  readonly positional: readonly unknown[];
};
type FixtureMethods = Readonly<Record<string, (positional: readonly unknown[]) => unknown>>;

export const binding = (method: string): GraphqlModelBinding => ({
  resolver: 'Users',
  method,
});
/** @throws {Error} */
export const inputId = (value: unknown): string => {
  if (typeof value !== 'object' || value === null) throw new Error('Expected parent');
  const id: unknown = Reflect.get(value, 'id');
  if (typeof id !== 'string') throw new Error('Expected parent id');
  return id;
};
export const byJson = (left: unknown, right: unknown): number =>
  JSON.stringify(left).localeCompare(JSON.stringify(right));
const bindingsOf = (fields: GraphqlModelFields) =>
  Object.fromEntries(
    Object.entries(fields).map(([type, owned]) => [
      type,
      Object.fromEntries(Object.keys(owned).map((name) => [name, binding(name)])),
    ]),
  );
export const models = {
  User: {
    kind: 'provided',
    mode: 'batch',
    provider: binding('provide'),
    properties: [
      { name: 'id', optional: false, value: { kind: 'scalar', name: 'ID' } },
      {
        name: 'name',
        optional: false,
        value: { kind: 'scalar', name: 'string' },
      },
      {
        name: '$friend',
        optional: false,
        value: { kind: 'scalar', name: 'string' },
      },
    ],
  },
} satisfies GraphqlModels;
export const modelFields: GraphqlModelFields = {
  User: {
    label: {
      kind: 'computed',
      mode: 'single',
      dependencies: ['name'],
      value: { kind: 'scalar', name: 'string' },
    },
    friend: {
      kind: 'relation',
      mode: 'single',
      dependencies: ['$friend'],
      target: 'User',
      shape: { kind: 'one', nullable: true },
    },
    peers: {
      kind: 'relation',
      mode: 'batch',
      dependencies: ['id'],
      target: 'User',
      shape: { kind: 'many', nullable: false, itemNullable: false },
    },
  },
};
const defaultMethods: FixtureMethods = {
  users: () => [{ id: 'a', ignored: true }, { id: 'b' }, { id: 'a' }],
  provide: (positional) => {
    const refs = positional[0];
    if (!Array.isArray(refs)) throw new Error('Expected provider refs');
    return new Map(
      refs.map((ref: unknown) => {
        const id: unknown =
          typeof ref === 'object' && ref !== null ? Reflect.get(ref, 'id') : undefined;
        return [id, { id, name: `User ${String(id)}`, $friend: id === 'a' ? 'b' : 'a' }];
      }),
    );
  },
  label: (positional) => JSON.stringify(positional[0]),
  friend: (positional) => {
    const parent = positional[0];
    const friend: unknown =
      typeof parent === 'object' && parent !== null ? Reflect.get(parent, '$friend') : undefined;
    return { id: friend };
  },
  peers: (positional) => {
    const refs = positional[0];
    if (!Array.isArray(refs)) throw new Error('Expected relation refs');
    return new Map(
      refs.map((ref: unknown) => {
        const id: unknown =
          typeof ref === 'object' && ref !== null ? Reflect.get(ref, 'id') : undefined;
        return [id, [{ id: 'a' }, { id: 'a' }]];
      }),
    );
  },
};

const rootBinding = (method: string, modelOutputType: string): GeneratedGraphqlBinding => ({
  ...binding(method),
  modelOutputType,
});
/** @throws {Error} */
const modelTypeSdl = (
  name: string,
  definition: GraphqlModels[string],
  fields: GraphqlModelFields,
): string => {
  const properties = definition.properties
    .filter((property) => !property.name.startsWith('$'))
    .map((property) => `${property.name}: ${renderGraphqlModelProperty(property)}`);
  const resolved = Object.entries(fields[name] ?? {}).map(
    ([field, descriptor]) => `${field}: ${renderGraphqlModelField(descriptor)}`,
  );
  return `type ${name} { ${[...properties, ...resolved].join(', ')} }`;
};
/** @throws {Error} */
export const execution = (
  methods: FixtureMethods,
  definitions: GraphqlModels,
  fieldDefinitions: GraphqlModelFields,
  roots: Readonly<Record<string, string>>,
) => {
  const calls: Invocation[] = [];
  const instance = Object.fromEntries(
    Object.entries(methods).map(([method, run]) => [
      method,
      (...positional: unknown[]) => {
        calls.push({ method, positional });
        return run(positional);
      },
    ]),
  );
  class Users {}
  const queryFields = Object.entries(roots).map(([field, type]) => `${field}: ${type}`);
  const { request } = createGraphqlExecution({
    runtime: {
      schemaSdl: [
        `type Query { ${queryFields.join(', ')} }`,
        ...Object.entries(definitions).map(([name, definition]) =>
          modelTypeSdl(name, definition, fieldDefinitions),
        ),
      ].join('\n'),
      bindings: {
        Query: Object.fromEntries(
          Object.entries(roots).map(([field, type]) => [field, rootBinding(field, type)]),
        ),
        ...bindingsOf(fieldDefinitions),
      },
      models: definitions,
      modelFields: fieldDefinitions,
    },
    resolvers: [Users],
    resolveResolver: () => instance,
  });
  return { calls, execute: (query: string) => request({ query }) };
};
/** @throws {Error} */
export const fixture = (
  overrides: FixtureMethods = {},
  definitions: GraphqlModels = models,
  fieldDefinitions: GraphqlModelFields = modelFields,
) =>
  execution({ ...defaultMethods, ...overrides }, definitions, fieldDefinitions, {
    users: '[User]!',
    user: 'User',
  });
