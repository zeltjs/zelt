import { resolve } from 'node:path';

import type { LinkedTypeInfo } from '@zeltjs/decorator-metadata/inspect';
import { getOrCreateProgram } from '@zeltjs/decorator-metadata/inspect';
import { describe, expect, it } from 'vitest';

import { readGraphqlOutputType } from './graphql-output-annotation.lib';
import * as scalarFixture from './test/fixtures/return-type-scalar';

const fixture = resolve(__dirname, 'test/fixtures/return-type-other-module.types.ts');

const centsValue: LinkedTypeInfo = {
  kind: 'object',
  properties: [
    {
      name: 'cents',
      type: { kind: 'primitive', type: 'number' },
      optional: false,
      accessor: false,
    },
  ],
};

// Reads a one-property object whose property is located at the declaration of `Priced.amount`,
// which is annotated with a scalar, and returns the kind the property was read as.
const readPropertyLocatedAtAmount = async (propertyName: string): Promise<string | undefined> => {
  const loaded = await getOrCreateProgram(resolve(__dirname, '../tsconfig.json'));
  if (loaded.isErr()) throw new Error(loaded.error.message);
  const start = loaded.value.program.getSourceFile(fixture)?.text.indexOf('readonly amount');
  if (start === undefined || start < 0) throw new Error('fixture does not declare amount');
  const base: LinkedTypeInfo = {
    kind: 'object',
    properties: [
      {
        name: propertyName,
        type: centsValue,
        optional: false,
        accessor: false,
        source: { fileName: fixture, start },
      },
    ],
  };
  const read = await readGraphqlOutputType(base, undefined, {
    ...loaded.value,
    scalarResolver: async () => ({ ...scalarFixture }),
  });
  return read.kind === 'object' ? read.properties[0]?.type.kind : undefined;
};

describe('a property declaration located by type metadata', () => {
  it('gives its scalar annotation to the property it declares', async () => {
    expect(await readPropertyLocatedAtAmount('amount')).toBe('graphqlScalar');
  });

  it('is ignored when it declares another name, as a Program read at another time may', async () => {
    expect(await readPropertyLocatedAtAmount('label')).toBe('object');
  });
});
