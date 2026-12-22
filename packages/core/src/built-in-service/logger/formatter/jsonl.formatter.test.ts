import { Container } from '@needle-di/core';
import { describe, expect, it } from 'vitest';

import type { LogEntry } from '../index';

import { JsonlFormatter } from './jsonl.formatter';

describe('JsonlFormatter', () => {
  it('standard fields take precedence over context', () => {
    const container = new Container();
    const formatter = container.get(JsonlFormatter);

    const entry: LogEntry = {
      level: 'info',
      message: 'test',
      timestamp: '2026-05-09T12:00:00.000Z',
      context: { level: 'MALICIOUS', message: 'OVERRIDE', extra: 'value' },
    };

    const result = formatter.format(entry);
    const parsed = JSON.parse(result);

    expect(parsed.level).toBe('info');
    expect(parsed.message).toBe('test');
    expect(parsed.extra).toBe('value');
  });

  it('handles BigInt in context', () => {
    const container = new Container();
    const formatter = container.get(JsonlFormatter);

    const entry: LogEntry = {
      level: 'info',
      message: 'test',
      timestamp: '2026-05-09T12:00:00.000Z',
      context: { bigValue: BigInt(9007199254740991) },
    };

    const result = formatter.format(entry);
    const parsed = JSON.parse(result);

    expect(parsed.bigValue).toBe('9007199254740991');
  });

  it('handles circular references in context', () => {
    const container = new Container();
    const formatter = container.get(JsonlFormatter);

    const circular: Record<string, unknown> = { name: 'test' };
    circular['self'] = circular;

    const entry: LogEntry = {
      level: 'info',
      message: 'test',
      timestamp: '2026-05-09T12:00:00.000Z',
      context: circular,
    };

    expect(() => formatter.format(entry)).not.toThrow();
    const result = formatter.format(entry);
    expect(result).toContain('[Circular]');
  });

  it('serializes Error instances with standard fields only and excludes arbitrary properties', () => {
    const container = new Container();
    const formatter = container.get(JsonlFormatter);
    const error = Object.assign(new TypeError('request failed'), {
      config: { headers: { authorization: 'Bearer secret-token' } },
    });

    const result = formatter.format({
      level: 'error',
      message: 'Job failed',
      timestamp: '2026-05-09T12:00:00.000Z',
      context: { error },
    });
    const parsed = JSON.parse(result) as { error: Record<string, unknown> };

    expect(parsed.error['name']).toBe('TypeError');
    expect(parsed.error['message']).toBe('request failed');
    expect(typeof parsed.error['stack']).toBe('string');
    expect(parsed.error['config']).toBeUndefined();
    expect(result).not.toContain('secret-token');
  });

  it('serializes nested causes and AggregateError entries with cycle and depth guards', () => {
    const container = new Container();
    const formatter = container.get(JsonlFormatter);

    const cyclic = new Error('loop');
    Object.defineProperty(cyclic, 'cause', { value: cyclic, configurable: true });

    let deep: Error = new Error('leaf');
    for (let i = 0; i < 8; i += 1) {
      deep = new Error(`layer-${i}`, { cause: deep });
    }

    const aggregate = new AggregateError([new Error('first'), cyclic], 'multiple failures');

    const result = formatter.format({
      level: 'error',
      message: 'Complex failure',
      timestamp: '2026-05-09T12:00:00.000Z',
      context: { aggregate, deep },
    });
    const parsed = JSON.parse(result) as {
      aggregate: { name: string; message: string; errors: { message: string; cause?: unknown }[] };
    };

    expect(parsed.aggregate.name).toBe('AggregateError');
    expect(parsed.aggregate.message).toBe('multiple failures');
    expect(parsed.aggregate.errors[0]?.message).toBe('first');
    expect(parsed.aggregate.errors[1]?.cause).toBe('[Circular]');
    expect(result).toContain('[MaxDepth]');
  });

  it('does not throw when an Error subclass has throwing getters', () => {
    const container = new Container();
    const formatter = container.get(JsonlFormatter);

    class BrokenError extends Error {
      override get message(): string {
        throw new Error('getter exploded');
      }
      override get stack(): string {
        throw new Error('stack exploded');
      }
    }

    const result = formatter.format({
      level: 'error',
      message: 'Broken error logged',
      timestamp: '2026-05-09T12:00:00.000Z',
      context: { error: new BrokenError() },
    });
    const parsed = JSON.parse(result) as { error: { name: string; message: string } };

    expect(parsed.error.name).toBe('Error');
    expect(parsed.error.message).toBe('');
  });
});
