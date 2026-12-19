import { expect, it } from 'vitest';
import { MAX_LIST_DEPTH, renderGraphqlModelProperty } from '../../../../runtime/model.types';
import { buildRuntimeSchema, parseGraphqlPrebuiltEntry } from '../../../../runtime/prebuilt/main';
import { read } from '../../../../test/fixtures/model-subject';
import { createGraphqlTypeContext } from '../../output/codegen';
import { readModelDeclaration, readModelDefinition } from './main';

const generate = (depth: number) => {
  const layers = ['type Layer0 = string | null | undefined;'];
  for (let n = 1; n <= depth; n++)
    layers.push(`type Layer${n} = readonly Layer${n - 1}[] | null | undefined;`);
  const { type, reader } = read(
    'RecordModel',
    `${layers.join('\n')} type RecordModel = {id:string; data?:Layer${depth}; $input:Layer${depth}}`,
  );
  const declaration = readModelDeclaration(type, reader);
  if (declaration.kind === 'rejected') return declaration;
  return readModelDefinition(
    {
      declaration: declaration.value,
      relations: new Set(),
      providers: [
        {
          invocation: { resolver: 'Rows', method: 'load' },
          mode: 'single',
          dependencies: ['id'],
          outputs: ['data', '$input'],
        },
      ],
    },
    reader,
    createGraphqlTypeContext(),
  );
};

it.each([65, MAX_LIST_DEPTH])(
  'loads a generated model with %i optional and nullable list layers',
  (depth) => {
    const result = generate(depth);
    if (result.kind === 'rejected') throw new Error(result.reason);
    const model = result.value;
    const fields = model.properties
      .filter((p) => p.visibility === 'public')
      .map((p) => `${p.name}: ${renderGraphqlModelProperty(p)}`);
    const entry = {
      resolversHash: 'test',
      runtime: {
        schemaSdl: `type Query { row: RecordModel! } type RecordModel { ${fields.join(' ')} }`,
        models: { RecordModel: model },
        modelFields: {
          Query: {
            row: {
              kind: 'query',
              invocation: { resolver: 'Rows', method: 'row' },
              target: 'RecordModel',
              shape: { kind: 'one', nullable: false },
            },
          },
        },
        bindings: {},
      },
    };
    const parsed = parseGraphqlPrebuiltEntry(JSON.parse(JSON.stringify(entry)));
    if (!parsed) throw new Error('Generated model did not survive prebuilt loading');
    expect(parsed.runtime.models).toEqual(entry.runtime.models);
    expect(buildRuntimeSchema(parsed.runtime).getType('RecordModel')).toBeDefined();
  },
);
it('rejects an extra list layer during generation', () => {
  expect(generate(MAX_LIST_DEPTH + 1)).toMatchObject({
    kind: 'rejected',
    reason: expect.stringContaining('nested lists'),
  });
});
