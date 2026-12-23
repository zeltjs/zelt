import { describe, expect, it } from 'vitest';
import { stringifyLog } from './stringify-log.lib';

describe('stringifyLog', () => {
  it('respects non-enumerable toJSON hooks before reading nested fields', () => {
    const user = {
      token: 'private',
      get deferred() {
        throw new Error('not materialized');
      },
    };
    Object.defineProperty(user, 'toJSON', {
      value(this: unknown, key: string) {
        return this === user && key === 'user' ? '[redacted]' : 'wrong receiver or key';
      },
    });
    const items = Object.defineProperty(['private'], 'toJSON', { value: () => [] });

    expect(JSON.parse(stringifyLog({ user, items }))).toEqual({ user: '[redacted]', items: [] });
  });

  it('keeps the log entry when error fields or custom inspection throw', () => {
    const fail = (): never => {
      throw new Error('unavailable');
    };
    const errors = [
      Object.defineProperty(new Error(), 'name', { get: fail }),
      Object.defineProperty(new Error(), 'message', { get: fail }),
      Object.assign(new Error(), { [Symbol.for('nodejs.util.inspect.custom')]: fail }),
    ];
    for (const error of errors) {
      expect(JSON.parse(stringifyLog({ error, requestId: 42 }))).toEqual({
        error: { name: 'Error', message: '', raw: '[Uninspectable Error]' },
        requestId: 42,
      });
    }
  });
});
