import { describe, expect, it } from 'vitest';

import { pathParam } from './path-param.lib';
import { runInEntryContext } from './test.lib';

describe('pathParam()', () => {
  it('returns the path param value', () => {
    const result = runInEntryContext(
      {
        pathParams: { id: '42' },
        request: new Request('http://localhost/'),
      },
      () => pathParam('id'),
    );
    expect(result).toBe('42');
  });

  it('throws when the path param is absent', () => {
    expect(() =>
      runInEntryContext(
        {
          pathParams: {},
          request: new Request('http://localhost/'),
        },
        () => pathParam('id'),
      ),
    ).toThrow(/path parameter "id" is not defined/);
  });
});
