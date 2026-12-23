import { Container } from '@needle-di/core';
import { describe, expect, it } from 'vitest';

import { PrettyFormatter } from './pretty.formatter';
import { PrettyFormatterConfig } from './pretty.formatter.config';

describe('PrettyFormatter', () => {
  it('formats Error instances with standard fields only', () => {
    const container = new Container();
    const formatter = new PrettyFormatter(container.get(PrettyFormatterConfig));
    const error = Object.assign(new Error('pretty failure'), {
      secret: 'do-not-leak',
    });

    const output = formatter.format({
      level: 'error',
      message: 'Task failed',
      timestamp: '2026-05-09T12:00:00.000Z',
      context: { error },
    });

    expect(output).toContain('Task failed');
    expect(output).toContain('pretty failure');
    expect(output).not.toContain('do-not-leak');
  });

  it('protects custom Error JSON and keeps readable siblings of broken cause properties', () => {
    class ClientError extends Error {
      toJSON() {
        return { config: 'secret-token' };
      }
    }
    const error = new ClientError('original');
    error.cause = {
      self: error,
      ok: 10n,
      get broken() {
        throw new Error('broken getter');
      },
    };
    const formatter = new PrettyFormatter(new Container().get(PrettyFormatterConfig));
    const output = formatter.format({
      level: 'error',
      message: 'Task failed',
      timestamp: '2026-05-09T12:00:00.000Z',
      context: { error },
    });

    expect(output).toContain('"message":"original"');
    expect(output).toContain('"ok":"10"');
    expect(output).toContain('"self":"[Circular]"');
    expect(output).toContain('"broken":"[Unreadable]"');
    expect(output).not.toContain('secret-token');
  });
});
