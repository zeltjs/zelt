import { describe, expect, it, vi } from 'vitest';

import { createApp } from '../../app';
import { Config, WaitUntilAdaptor } from '../../built-in-service';
import { inject, LifecycleManager, ZeltLifecycleStateError } from '../../kernel';
import { http } from '../http/http.feature';
import { Controller } from '../http/routing/controller.decorator';
import { Get } from '../http/routing/http-method.decorator';
import { TaskService } from './task.service';
import { TaskRunnerSynchronousShutdownError } from './task-runner.lib';

describe('TaskService', () => {
  it('keeps the runtime disposed after an actual lifecycle shutdown failure', async () => {
    const runtime = await createApp([], { contextMode: 'sync' }).createRuntime();
    const tasks = await runtime.get(TaskService);
    const lifecycle = await runtime.get(LifecycleManager);
    const shutdownError = new Error('resource shutdown failed');
    lifecycle.register({
      startup: () => {},
      shutdown: () => {
        throw shutdownError;
      },
    });
    await lifecycle.startupPending();

    await expect(runtime.shutdown()).rejects.toMatchObject({
      errors: [{ errors: [shutdownError] }],
    });
    expect(() => runtime.registerShutdown(() => {})).toThrow(ZeltLifecycleStateError);
    expect(() => tasks.run(() => {})).toThrow(ZeltLifecycleStateError);
    await expect(runtime.get(TaskService)).rejects.toBeInstanceOf(ZeltLifecycleStateError);
  });

  it('retries shutdown when a task starts while a shutdown callback is awaited', async () => {
    const runtime = await createApp([], { contextMode: 'sync' }).createRuntime();
    const tasks = await runtime.get(TaskService);
    const lifecycle = await runtime.get(LifecycleManager);
    const events: string[] = [];
    const resource = lifecycle.register({
      startup: () => ({ client: 'available' }),
      shutdown: () => {
        events.push('resource-stopped');
      },
    });
    await lifecycle.startupPending();
    let finishCallback!: () => void;
    const callbackGate = new Promise<void>((resolve) => {
      finishCallback = resolve;
    });
    let notifyCallbackStarted!: () => void;
    const callbackStarted = new Promise<void>((resolve) => {
      notifyCallbackStarted = resolve;
    });
    runtime.registerShutdown(async () => {
      events.push('callback-started');
      notifyCallbackStarted();
      await callbackGate;
      events.push('callback-finished');
    });
    let finishTask!: () => void;
    const taskGate = new Promise<void>((resolve) => {
      finishTask = resolve;
    });
    const stopping = runtime.shutdown();
    await callbackStarted;
    const completion = tasks.runAndWait(() => taskGate);
    finishCallback();

    await expect(stopping).rejects.toMatchObject({
      errors: [expect.any(TaskRunnerSynchronousShutdownError)],
    });
    expect(resource.client).toBe('available');
    expect(await runtime.get(TaskService)).toBe(tasks);
    expect(events).toEqual(['callback-started', 'callback-finished']);

    finishTask();
    await completion;
    await runtime.shutdown();
    await runtime.shutdown();
    expect(events).toEqual(['callback-started', 'callback-finished', 'resource-stopped']);
    expect(() => resource.client).toThrow(ZeltLifecycleStateError);
    expect(() => runtime.registerShutdown(() => {})).toThrow(ZeltLifecycleStateError);
  });

  it('preserves the runtime and services when shutdown rejects active synchronous tasks', async () => {
    const runtime = await createApp([], { contextMode: 'sync' }).createRuntime();
    const tasks = await runtime.get(TaskService);
    const lifecycle = await runtime.get(LifecycleManager);
    const events: string[] = [];
    const resource = lifecycle.register({
      startup: () => ({ client: 'available' }),
      shutdown: () => {
        events.push('resource-stopped');
      },
    });
    await lifecycle.startupPending();
    runtime.registerShutdown(() => {
      events.push('callback-stopped');
    });
    let finishTask!: () => void;
    const gate = new Promise<void>((resolve) => {
      finishTask = resolve;
    });
    const completion = tasks.runAndWait(() => gate);

    await expect(runtime.shutdown()).rejects.toBeInstanceOf(TaskRunnerSynchronousShutdownError);
    expect(events).toEqual([]);
    expect(resource.client).toBe('available');
    expect(await runtime.get(TaskService)).toBe(tasks);
    runtime.registerShutdown(() => {
      events.push('late-callback-stopped');
    });

    finishTask();
    await completion;
    await tasks.runAndWait(() => {});
    await runtime.shutdown();
    await runtime.shutdown();

    expect(events).toEqual(['callback-stopped', 'late-callback-stopped', 'resource-stopped']);
    expect(() => resource.client).toThrow(ZeltLifecycleStateError);
    await expect(runtime.get(TaskService)).rejects.toBeInstanceOf(ZeltLifecycleStateError);
  });

  it('run() via runtime.get executes a task in the background', async () => {
    const app = createApp([]);
    const runtime = await app.createRuntime();
    const service = await runtime.get(TaskService);
    const task = vi.fn();

    service.run(task, { name: 'background-task' });

    await vi.waitFor(() => expect(task).toHaveBeenCalledTimes(1));
    await runtime.shutdown();
  });

  it('runtime.shutdown() drains active tasks even though TaskService was resolved lazily', async () => {
    const app = createApp([]);
    const runtime = await app.createRuntime();
    const service = await runtime.get(TaskService);
    const events: string[] = [];
    let finishTask!: () => void;
    const gate = new Promise<void>((resolve) => {
      finishTask = resolve;
    });

    service.run(async () => {
      await gate;
      events.push('task-finished');
    });

    const shutdownPromise = runtime.shutdown().then(() => events.push('shutdown-finished'));
    finishTask();
    await shutdownPromise;

    expect(events).toEqual(['task-finished', 'shutdown-finished']);
  });

  it('logs task failures through the logger with the task name', async () => {
    const app = createApp([]);
    const runtime = await app.createRuntime();
    const service = await runtime.get(TaskService);
    // ConsoleTransport.write() always calls console.log regardless of level
    // (see built-in-service/logger/transport/console.transport.ts and the
    // spy convention in logger.integration.test.ts) — do NOT spy console.error.
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      service.run(
        () => {
          throw new Error('background failure');
        },
        { name: 'failing-task' },
      );

      await vi.waitFor(() => {
        const output = logSpy.mock.calls.map((call) => call.join(' ')).join('\n');
        expect(output).toContain('failing-task');
      });
    } finally {
      logSpy.mockRestore();
      await runtime.shutdown();
    }
  });

  it('afterResponse() from an HTTP controller starts the task after the response', async () => {
    const events: string[] = [];
    let finishTask!: () => void;
    const taskFinished = new Promise<void>((resolve) => {
      finishTask = resolve;
    });

    @Controller('/tasks')
    class TasksController {
      constructor(private readonly taskService: TaskService = inject(TaskService)) {}

      @Get('/after-response')
      runAfterResponse() {
        this.taskService.afterResponse(
          async () => {
            events.push('task-started');
            await taskFinished;
            events.push('task-finished');
          },
          { name: 'after-response-task' },
        );
        events.push('controller-returned');
        return { ok: true };
      }
    }

    const app = createApp([http({ controllers: [TasksController] })]);
    const runtime = await app.createRuntime();

    const response = await runtime.http.request('/tasks/after-response');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(events).toEqual(['controller-returned']);

    await vi.waitFor(() => expect(events).toEqual(['controller-returned', 'task-started']));
    finishTask();
    await vi.waitFor(() =>
      expect(events).toEqual(['controller-returned', 'task-started', 'task-finished']),
    );

    await runtime.shutdown();
  });

  it('afterResponse() outside an HTTP context falls back to background execution', async () => {
    const app = createApp([]);
    const runtime = await app.createRuntime();
    const taskService = await runtime.get(TaskService);
    const task = vi.fn();

    taskService.afterResponse(task, { name: 'fallback-task' });

    await vi.waitFor(() => expect(task).toHaveBeenCalledTimes(1));
    await runtime.shutdown();
  });

  it('routes task and flush promises through a custom WaitUntilAdaptor', async () => {
    const registered: Promise<void>[] = [];

    @Config
    class RecordingWaitUntilAdaptor extends WaitUntilAdaptor {
      override waitUntil(promise: Promise<void>): void {
        registered.push(promise);
      }
    }

    @Controller('/tasks')
    class TasksController {
      constructor(private readonly taskService: TaskService = inject(TaskService)) {}

      @Get('/after-response')
      trigger() {
        this.taskService.afterResponse(() => {
          events.push('task-ran');
        });
        return { ok: true };
      }
    }

    const events: string[] = [];
    const app = createApp([http({ controllers: [TasksController] })]);
    const runtime = await app.createRuntime({ configs: [RecordingWaitUntilAdaptor] });

    const response = await runtime.http.request('/tasks/after-response');
    expect(response.status).toBe(200);
    expect(registered.length).toBeGreaterThanOrEqual(1); // flush promise registered synchronously

    await Promise.all(registered);
    await vi.waitFor(() => expect(events).toEqual(['task-ran']));
    await runtime.shutdown();
  });

  it('run() and afterResponse() throw ZeltLifecycleStateError after shutdown', async () => {
    const app = createApp([]);
    const runtime = await app.createRuntime();
    const taskService = await runtime.get(TaskService);

    await runtime.shutdown();

    expect(() => taskService.run(() => {})).toThrow(ZeltLifecycleStateError);
    expect(() => taskService.afterResponse(() => {})).toThrow(ZeltLifecycleStateError);
  });
});
