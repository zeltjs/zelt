import { describe, expect, it } from 'vitest';
import { HTTPException } from '../../../index';

describe('HTTPException', () => {
  it('preserves the cause and uses the message by default', async () => {
    const cause = new Error('missing');
    const error = new HTTPException(404, { message: 'not found', cause });
    expect(error.cause).toBe(cause);
    expect(error.status).toBe(404);
    expect(await error.getResponse().text()).toBe('not found');
  });
  it('uses explicit response headers and body with the exception status', async () => {
    const result = new HTTPException(409, { res: Response.json({ conflict: true }) }).getResponse();
    expect(result.status).toBe(409);
    expect(result.headers.get('Content-Type')).toContain('application/json');
    expect(await result.json()).toEqual({ conflict: true });
  });
});
