import { describe, expect, it, vi } from 'vitest';
import { LifecycleManager } from '../../kernel';
import { createBootstrapMiddleware } from './http-bootstrap.lib';
import { registerAfterResponseCallback } from './request';

describe('createBootstrapMiddleware', () => {
  it('notifies waitUntil once with an empty, closed callback registry', async () => {
    const completions: Promise<void>[] = [];
    const registrations: boolean[] = [];
    const callback = vi.fn();
    const waitUntil = vi.fn((completion: Promise<void>) => {
      completions.push(completion);
      registrations.push(registerAfterResponseCallback(callback));
    });
    const run = createBootstrapMiddleware(new LifecycleManager(), undefined, waitUntil);
    const response = await run(async () => Response.json({ ok: true }));
    expect(await response.json()).toEqual({ ok: true });
    expect(waitUntil).toHaveBeenCalledOnce();
    expect(registrations).toEqual([false]);
    await expect(completions[0]).resolves.toBeUndefined();
    expect(callback).not.toHaveBeenCalled();
  });

  it('flushes after-response callbacks when the request pipeline throws', async () => {
    vi.useFakeTimers();
    try {
      const lifecycle = {
        startupPending: vi.fn().mockResolvedValue(undefined),
      } as unknown as LifecycleManager;
      const error = new Error('after-response failed');
      const callback = vi.fn(async () => {
        throw error;
      });
      const onAfterResponseError = vi.fn();
      const middleware = createBootstrapMiddleware(lifecycle, onAfterResponseError);

      await expect(
        middleware(async () => {
          registerAfterResponseCallback(callback);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');

      await vi.runOnlyPendingTimersAsync();
      expect(callback).toHaveBeenCalledOnce();
      expect(onAfterResponseError).toHaveBeenCalledWith(error);
    } finally {
      vi.useRealTimers();
    }
  });

  it('forwards a synchronously throwing waitUntil hook to the error handler without failing the request', async () => {
    const lifecycle = {
      startupPending: vi.fn().mockResolvedValue(undefined),
    } as unknown as LifecycleManager;
    const onAfterResponseError = vi.fn();
    const error = new Error('waitUntil rejected registration');
    const waitUntil = vi.fn(() => {
      throw error;
    });
    const next = vi.fn(async () => new Response());
    const middleware = createBootstrapMiddleware(lifecycle, onAfterResponseError, waitUntil);

    await expect(middleware(next)).resolves.toBeInstanceOf(Response);

    expect(next).toHaveBeenCalledOnce();
    expect(waitUntil).toHaveBeenCalledOnce();
    expect(onAfterResponseError).toHaveBeenCalledWith(error);
  });

  it('forwards after-response callback rejections to the provided error handler', async () => {
    vi.useFakeTimers();
    try {
      const lifecycle = {
        startupPending: vi.fn().mockResolvedValue(undefined),
      } as unknown as LifecycleManager;
      const onAfterResponseError = vi.fn();
      const error = new Error('boom');
      const middleware = createBootstrapMiddleware(lifecycle, onAfterResponseError);

      await middleware(async () => {
        registerAfterResponseCallback(async () => {
          throw error;
        });
        return new Response();
      });

      await vi.runOnlyPendingTimersAsync();
      expect(onAfterResponseError).toHaveBeenCalledWith(error);
    } finally {
      vi.useRealTimers();
    }
  });
});
