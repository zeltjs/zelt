import { resolve } from 'node:path';

import { getOrCreateProgram } from '@zeltjs/decorator-metadata/inspect';
import { describe, expect, it, vi } from 'vitest';

import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
import type { GqlOutput } from './index';
import { Query, Resolver } from './index';
import { CentsScalar } from './test/fixtures/return-type-scalar';

type Quad<T> = { readonly a: T; readonly b: T; readonly c: T; readonly d: T };
type Quad8<T> = Quad<Quad<Quad<Quad<Quad<Quad<Quad<Quad<T>>>>>>>>;
type PricedLeaf = { readonly price: GqlOutput<typeof CentsScalar> };

@Resolver()
class WideDiamond {
  @Query()
  f(): Quad8<PricedLeaf> {
    throw new Error('unused');
  }
}

type Low = { readonly price: GqlOutput<typeof CentsScalar> };
type Mid = { readonly a: Low; readonly b: Low; readonly c: Low; readonly d: Low };
type High = { readonly a: Mid; readonly b: Mid; readonly c: Mid; readonly d: Mid };
type Top = { readonly a: High; readonly b: High; readonly c: High; readonly d: High };

@Resolver()
class PlainDiamond {
  @Query()
  f(): Top {
    throw new Error('unused');
  }
}

const tsconfig = resolve(__dirname, '../tsconfig.json');

// Counts how often the marker of the scalar is asked for its name: once per type that is read.
const countScalarReads = async (
  resolver: typeof WideDiamond | typeof PlainDiamond,
): Promise<{ readonly scalarReads: number; readonly schemaSdl: string }> => {
  const program = await getOrCreateProgram(tsconfig);
  if (program.isErr()) throw program.error;
  const { checker } = program.value;
  const getPropertyOfType = vi.spyOn(checker, 'getPropertyOfType');
  try {
    const runtime = await generateGraphqlRuntimeForResolvers([resolver], {
      tsconfig,
      scalars: [CentsScalar],
    });
    const scalarReads = getPropertyOfType.mock.calls.filter(
      ([type, name]) => name === 'name' && checker.typeToString(type).includes('"Cents"'),
    ).length;
    return { scalarReads, schemaSdl: runtime.schemaSdl };
  } finally {
    getPropertyOfType.mockRestore();
  }
};

describe('cost of a type that many fields reach', () => {
  it('reads a type under eight levels of one generic once', async () => {
    const { scalarReads, schemaSdl } = await countScalarReads(WideDiamond);

    // Eight levels of Quad reach PricedLeaf through 4^8 paths; its scalar marker is read once.
    expect(scalarReads).toBe(1);
    expect(schemaSdl).toContain('price: Cents!');
  });

  it('reads a type under three levels of declared types once', async () => {
    const { scalarReads, schemaSdl } = await countScalarReads(PlainDiamond);

    // Top reaches Low through 4^3 paths; its scalar marker is read once.
    expect(scalarReads).toBe(1);
    expect(schemaSdl).toContain('price: Cents!');
  });
});
