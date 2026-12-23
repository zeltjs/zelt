import type { TransportBinding } from '@zeltjs/core';
import {
  Config,
  createApp,
  LifecycleManager,
  LoggerConfig,
  RuntimeShutdownService,
  TaskService,
} from '@zeltjs/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onNode } from './on-node';

afterEach(() => vi.restoreAllMocks());

describe('onNode shutdown', () => {
  it('preserves the common shutdown operation and waits for concurrent callers', async () => {
    const app = await onNode(createApp([]));
    const service = await app.get(RuntimeShutdownService);
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    app.registerShutdown(async () => {
      started.resolve();
      await gate.promise;
    });
    const first = app.shutdown();
    try {
      expect(app.shutdown).toBe(service.shutdown);
      expect(app.shutdown()).toBe(first);
      await started.promise;
    } finally {
      gate.resolve();
      await first;
    }
  });

  it('reports failed cleanup to every concurrent caller', async () => {
    const app = await onNode(createApp([]));
    const cleanup = vi.fn(() => {
      throw new Error('cleanup failed');
    });
    app.registerShutdown(cleanup);
    const results = await Promise.allSettled([app.shutdown(), app.shutdown()]);
    expect(results).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }]);
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it.each(['SIGINT', 'SIGTERM'] as const)(
    'passes the original shutdown failure to the formatter on %s',
    async (signal) => {
      const existing = new Set(process.listeners(signal));
      const failures: unknown[] = [];
      @Config
      class CaptureErrors extends LoggerConfig {
        override get transports(): readonly TransportBinding[] {
          return super.transports.map(({ transport, formatter }) => ({
            transport,
            formatter: {
              format(entry) {
                failures.push(entry.context['error']);
                return formatter.format(entry);
              },
            },
          }));
        }
      }
      const app = await onNode(createApp([]), { configs: [CaptureErrors] });
      const handler = process.listeners(signal).find((candidate) => !existing.has(candidate));
      if (!handler) throw new Error('adapter did not attach a signal handler');
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const failure = new Error('resource cleanup failed');
      app.registerShutdown(() => {
        throw failure;
      });
      handler(signal);
      const [result] = await Promise.allSettled([app.shutdown()]);
      if (result.status !== 'rejected') throw new Error('Expected shutdown to fail');
      expect(result.reason).toBeInstanceOf(AggregateError);
      expect(failures).toHaveLength(1);
      expect(failures[0]).toBe(result.reason);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Node application shutdown failed'));
      expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
        error: {
          name: 'AggregateError',
          message: 'Runtime shutdown encountered errors',
          raw: expect.stringContaining(failure.message),
        },
      });
      expect(process.listeners(signal)).not.toContain(handler);
    },
  );

  it('keeps signal handlers after a refused shutdown and cleans up on retry', async () => {
    const existing = new Set(process.listeners('SIGINT'));
    const app = await onNode(createApp([], { contextMode: 'sync' }));
    const handlers = process.listeners('SIGINT');
    const handler = handlers.find((candidate) => !existing.has(candidate));
    if (!handler) throw new Error('adapter did not attach a signal handler');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const tasks = await app.get(TaskService);
    const gate = Promise.withResolvers<void>();
    const task = tasks.runAndWait(() => gate.promise);
    const cleanup = vi.fn();
    app.registerShutdown(cleanup);
    await Promise.resolve();
    try {
      handler('SIGINT');
      await expect(app.shutdown()).rejects.toThrow('Cannot wait for active tasks');
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Cannot wait for active tasks'));
      expect(process.listeners('SIGINT')).toEqual(handlers);
      expect(cleanup).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
      await task;
      await app.shutdown();
    }
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it.each(['SIGINT', 'SIGTERM'] as const)(
    'shares %s with manual shutdown and detaches signals after resource cleanup',
    async (signal) => {
      const existing = new Set(process.listeners(signal));
      const app = await onNode(createApp([]));
      const handler = process.listeners(signal).find((candidate) => !existing.has(candidate));
      if (!handler) throw new Error('adapter did not attach a signal handler');
      const lifecycle = await app.get(LifecycleManager);
      const gate = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      const cleanup = vi.fn(async () => {
        started.resolve();
        await gate.promise;
      });
      lifecycle.register({ startup: () => {}, shutdown: cleanup });
      await lifecycle.startupPending();
      handler(signal);
      handler(signal);
      const stopping = app.shutdown();
      try {
        await started.promise;
        expect(process.listeners(signal)).toContain(handler);
      } finally {
        gate.resolve();
        await stopping;
      }
      expect(cleanup).toHaveBeenCalledOnce();
      expect(process.listeners(signal)).not.toContain(handler);
    },
  );
});
