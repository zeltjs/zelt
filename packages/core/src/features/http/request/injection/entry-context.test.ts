import { describe, expect, it } from 'vitest';
import { requestContext } from '..';
import { request } from './request.lib';
import { runInEntryContext } from './test.lib';

const createJsonRequest = (body: unknown) =>
  new Request('http://localhost/test', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });
describe('entry-context', () => {
  it('returns the running context inside runInEntryContext', async () => {
    const raw = createJsonRequest({ hello: 'world' });
    const pathParams = { id: '42' };

    await runInEntryContext({ request: raw, pathParams }, async () => {
      expect(requestContext().request).toBe(raw);
      expect(await request().body()).toEqual({ hello: 'world' });
      expect(request().pathParam('id')).toBe('42');
    });
  });

  it('throws when called outside runInEntryContext', () => {
    expect(() => requestContext()).toThrow(/outside entry execution/);
  });

  it('isolates concurrent contexts', async () => {
    const [a, b] = await Promise.all([
      runInEntryContext({ request: createJsonRequest('A') }, async () => {
        await new Promise((r) => setTimeout(r, 10));
        return await request().body();
      }),
      runInEntryContext({ request: createJsonRequest('B') }, async () => request().body()),
    ]);
    expect(a).toBe('A');
    expect(b).toBe('B');
  });
});
