import { describe, expect, it } from 'vitest';
import { withResponseHeaders } from './response-headers.lib';

describe('withResponseHeaders', () => {
  it('appends cookies while preserving the body and existing cookies', async () => {
    const original = new Response('created', { status: 201, headers: { 'Set-Cookie': 'a=1' } });
    const updated = withResponseHeaders(original, (h) => h.append('Set-Cookie', 'b=2'));
    expect(updated.status).toBe(201);
    expect(await updated.text()).toBe('created');
    expect(updated.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(original.headers.getSetCookie()).toEqual(['a=1']);
  });
  it('rejects a consumed body', async () => {
    const original = new Response('used');
    await original.text();
    expect(() => withResponseHeaders(original, (h) => h.delete('ETag'))).toThrow(TypeError);
  });
});
