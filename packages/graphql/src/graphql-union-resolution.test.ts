import { describe, expect, it } from 'vitest';

import {
  parseGraphqlUnionResolution,
  resolveGraphqlUnionMember,
} from './graphql-union-resolution.lib';

describe('parseGraphqlUnionResolution', () => {
  it('keeps a __proto__ discriminator value read from a manifest', () => {
    const resolution = parseGraphqlUnionResolution(
      JSON.parse('{"by":"discriminator","field":"type","members":{"__proto__":"Proto","b":"B"}}'),
    );

    expect(
      resolution && resolveGraphqlUnionMember('Tagged', resolution, { type: '__proto__' }),
    ).toBe('Proto');
  });
});
