import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
import type { GqlOutput } from './index';
import { Query, Resolver } from './index';
import type { CentsScalar } from './test/fixtures/return-type-scalar';
import * as scalarFixture from './test/fixtures/return-type-scalar';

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

const countScalarReads = async (
  resolver: typeof WideDiamond | typeof PlainDiamond,
): Promise<{ readonly scalarReads: number; readonly schemaSdl: string }> => {
  let scalarReads = 0;
  const runtime = await generateGraphqlRuntimeForResolvers([resolver], {
    tsconfig,
    scalarResolver: async () => {
      scalarReads += 1;
      return { ...scalarFixture };
    },
  });
  return { scalarReads, schemaSdl: runtime.schemaSdl };
};

describe('cost of a type that many fields reach', () => {
  it('reads a type under eight levels of one generic once', async () => {
    const { scalarReads, schemaSdl } = await countScalarReads(WideDiamond);

    // Eight levels of Quad reach PricedLeaf through 4^8 paths; its scalar annotation is read once.
    expect(scalarReads).toBe(1);
    expect(schemaSdl).toContain('price: Cents!');
  });

  it('reads a type under three levels of declared types once', async () => {
    const { scalarReads, schemaSdl } = await countScalarReads(PlainDiamond);

    // Top reaches Low through 4^3 paths; its scalar annotation is read once.
    expect(scalarReads).toBe(1);
    expect(schemaSdl).toContain('price: Cents!');
  });
});
