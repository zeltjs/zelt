import { expect, it } from 'vitest';
import { createGraphqlExecutor } from '../../../../index';
import { renderGraphqlModelProperty } from '../../../../runtime/model.types';
import { parseGraphqlPrebuiltEntry } from '../../../../runtime/prebuilt/main';
import { read } from '../../../../test/fixtures/model-subject';
import { createGraphqlTypeContext } from '../../output/codegen';
import { readModelDeclaration, readModelDefinition } from './main';

const declarations = `
interface Fields<T> {
  nick?: T;
  note?: T | undefined;
  required: T | undefined;
  nullable?: T | null;
  $nick?: T;
  $note?: T | undefined;
}
interface User extends Fields<string> { id: string; }
type Projection = Pick<User, keyof User>;
type Generated = { [K in 'nick' | 'note']?: K extends 'nick' ? string : string | undefined };
interface Mapped extends Generated { id: string; }
`;

/** @throws {Error} */
const generate = (form: string, exactOptionalPropertyTypes: boolean) => {
  const { type, reader } = read(form, declarations, { exactOptionalPropertyTypes });
  const declaration = readModelDeclaration(type, reader);
  if (declaration.kind === 'rejected') throw new Error(declaration.reason);
  const keys = [...declaration.value.properties.keys()].filter((key) => key !== 'id');
  const providers: import('../../../../runtime/model.types').GraphqlProvider[] = [
    {
      invocation: { resolver: 'Users', method: 'load' },
      mode: 'single',
      dependencies: ['id'],
      outputs: keys.filter((key) => key !== 'required'),
    },
  ];
  if (keys.includes('required'))
    providers.push({
      invocation: { resolver: 'Users', method: 'consume' },
      mode: 'single',
      dependencies: ['$nick', '$note'],
      outputs: ['required'],
    });
  const result = readModelDefinition(
    {
      declaration: declaration.value,
      providers,
      relations: new Set(),
    },
    reader,
    createGraphqlTypeContext(),
  );
  if (result.kind === 'rejected') throw new Error(result.reason);
  return result.value;
};

it.each([true, false])(
  'separates property presence from undefined when exactOptionalPropertyTypes is %s',
  (exact) => {
    for (const name of ['User', 'Projection', 'Mapped']) {
      const model = generate(name, exact);
      const property = (key: string) => model.properties.find((p) => p.name === key);
      expect(property('nick')).toMatchObject({
        optional: true,
        value: { nullable: false, undefinable: !exact },
      });
      expect(property('note')).toMatchObject({
        optional: true,
        value: { nullable: false, undefinable: true },
      });
      if (name === 'Mapped') continue;
      expect(property('required')).toMatchObject({
        optional: false,
        value: { nullable: false, undefinable: true },
      });
      expect(property('nullable')).toMatchObject({
        optional: true,
        value: { nullable: true, undefinable: !exact },
      });
      expect(property('$nick')).toMatchObject({
        optional: true,
        value: { nullable: false, undefinable: !exact },
      });
      expect(property('$note')).toMatchObject({
        optional: true,
        value: { nullable: false, undefinable: true },
      });
    }
  },
);

class Users {
  constructor(private readonly values: object) {}
  row() {
    return { id: '1' };
  }
  load() {
    return this.values;
  }
  consume() {
    return { required: undefined };
  }
}

it.each([true, false])(
  'checks present provider values after a prebuilt round trip (exact=%s)',
  async (exact) => {
    const model = generate('User', exact);
    const fields = model.properties
      .filter((p) => p.visibility === 'public')
      .map((p) => `${p.name}: ${renderGraphqlModelProperty(p)}`);
    const runtime = {
      schemaSdl: `type Query { user: User! } type User { ${fields.join(' ')} }`,
      bindings: { Query: { user: { resolver: 'Users', method: 'row', resultMode: 'sync' } } },
      models: { User: model },
      modelFields: {},
      referenceTypes: { 'Query.user': 'User!' },
    };
    const entry = parseGraphqlPrebuiltEntry(
      JSON.parse(JSON.stringify({ runtime, resolversHash: 'test' })),
    );
    if (!entry) throw new Error('invalid generated prebuilt');
    const run = (row: object) =>
      createGraphqlExecutor({
        runtime: entry.runtime,
        resolvers: [Users],
        resolveResolver: () => new Users(row),
      })({ query: '{ user { nick note required } }' });
    const missing = { data: { user: { nick: null, note: null, required: null } } };
    expect(await run({})).toEqual(missing);
    expect(await run({ note: undefined, $note: undefined })).toEqual(missing);
    for (const key of ['nick', '$nick']) {
      const result = await run({ [key]: undefined });
      if (exact) expect(result.errors?.[0]?.message).toContain(`invalid User.${key}`);
      else expect(result).toEqual(missing);
    }
  },
);
