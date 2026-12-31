import { describe, expect, it } from 'vitest';

import { resolveClientIp } from './resolve-client-ip.lib';

describe('resolveClientIp', () => {
  it('reads cf-connecting-ip first', () => {
    const headers = new Headers({
      'cf-connecting-ip': '1.1.1.1',
      'x-forwarded-for': '2.2.2.2',
    });
    expect(resolveClientIp(headers)).toBe('1.1.1.1');
  });

  it('falls back to x-real-ip when cf header missing', () => {
    const headers = new Headers({
      'x-real-ip': '3.3.3.3',
      'x-forwarded-for': '2.2.2.2',
    });
    expect(resolveClientIp(headers)).toBe('3.3.3.3');
  });

  it('falls back to first x-forwarded-for entry', () => {
    const headers = new Headers({
      'x-forwarded-for': '4.4.4.4, 5.5.5.5',
    });
    expect(resolveClientIp(headers)).toBe('4.4.4.4');
  });

  it('returns undefined when no headers available', () => {
    const headers = new Headers({});
    expect(resolveClientIp(headers)).toBeUndefined();
  });
});
