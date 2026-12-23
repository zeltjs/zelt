import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import { http } from '../http/http.feature';
import { Cron } from './schedule/cron.decorator';
import { Scheduled } from './schedule/scheduled.decorator';
import type { SchedulerCapabilities } from './scheduler.feature';
import { scheduler } from './scheduler.feature';

describe('createApp with schedulers', () => {
  let readyApp:
    | { readonly scheduler: SchedulerCapabilities; readonly shutdown: () => Promise<void> }
    | undefined;

  // Fixing the clock on a whole-second boundary makes '* * * * * *' fire at
  // exactly +1000ms instead of after a leftover fraction of the real second.
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(async () => {
    if (readyApp) {
      await readyApp.shutdown();
      readyApp = undefined;
    }
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('accepts schedulers option and provides scheduler methods', async () => {
    @Scheduled()
    class TestScheduler {
      @Cron('0 * * * *')
      hourlyTask() {}
    }

    const app = createApp([http({ controllers: [] }), scheduler([TestScheduler])]);
    readyApp = await app.createRuntime();

    expect(readyApp.scheduler.startScheduler).toBeDefined();
    expect(readyApp.scheduler.stopScheduler).toBeDefined();
  });

  it('scheduler does not run automatically after createRuntime()', async () => {
    const taskFn = vi.fn();

    @Scheduled()
    class TestScheduler {
      @Cron('* * * * * *')
      everySecond() {
        taskFn();
      }
    }

    const app = createApp([http({ controllers: [] }), scheduler([TestScheduler])]);
    readyApp = await app.createRuntime();

    await vi.advanceTimersByTimeAsync(1500);
    expect(taskFn).not.toHaveBeenCalled();
  });

  it('scheduler runs after explicit startScheduler()', async () => {
    const taskFn = vi.fn();

    @Scheduled()
    class TestScheduler {
      @Cron('* * * * * *')
      everySecond() {
        taskFn();
      }
    }

    const app = createApp([http({ controllers: [] }), scheduler([TestScheduler])]);
    readyApp = await app.createRuntime();
    await readyApp.scheduler.startScheduler();

    await vi.advanceTimersByTimeAsync(1000);
    expect(taskFn).toHaveBeenCalledTimes(1);
  });

  it.each(['throw', 'reject'])(
    'logs a job failure (%s) and runs again on schedule',
    async (mode) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const failure = new Error('relay failed');

      @Scheduled()
      class RelayScheduler {
        @Cron('* * * * * *')
        relay() {
          if (mode === 'throw') throw failure;
          return Promise.reject(failure);
        }
      }

      readyApp = await createApp([scheduler([RelayScheduler])]).createRuntime();
      await readyApp.scheduler.startScheduler();

      await vi.advanceTimersByTimeAsync(1000);
      expect(log).toHaveBeenCalledOnce();
      expect(JSON.parse(log.mock.calls.flat().join(''))).toMatchObject({
        level: 'error',
        message: 'Scheduled job failed',
        scheduler: 'RelayScheduler',
        jobName: 'relay',
        cronExpression: '* * * * * *',
        error: { message: failure.message },
      });

      await vi.advanceTimersByTimeAsync(1000);
      expect(log).toHaveBeenCalledTimes(2);
    },
  );

  it('keeps scheduling when reporting a job failure throws', async () => {
    const log = vi.spyOn(console, 'log').mockImplementationOnce(() => {
      throw new Error('transport failed');
    });
    const run = vi.fn().mockRejectedValueOnce(new Error('job failed'));

    @Scheduled()
    class TestScheduler {
      @Cron('* * * * * *')
      runJob() {
        return run();
      }
    }

    readyApp = await createApp([scheduler([TestScheduler])]).createRuntime();
    await readyApp.scheduler.startScheduler();

    await vi.advanceTimersByTimeAsync(2000);
    expect(log).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('stopScheduler() stops scheduled tasks', async () => {
    const taskFn = vi.fn();

    @Scheduled()
    class TestScheduler {
      @Cron('* * * * * *')
      everySecond() {
        taskFn();
      }
    }

    const app = createApp([http({ controllers: [] }), scheduler([TestScheduler])]);
    readyApp = await app.createRuntime();
    await readyApp.scheduler.startScheduler();

    await vi.advanceTimersByTimeAsync(1000);
    expect(taskFn).toHaveBeenCalledTimes(1);

    const callCountBefore = taskFn.mock.calls.length;
    await readyApp.scheduler.stopScheduler();

    await vi.advanceTimersByTimeAsync(1500);
    expect(taskFn.mock.calls.length).toBe(callCountBefore);
  });

  it('shutdown() stops a running scheduler without explicit stopScheduler()', async () => {
    const task = vi.fn();
    @Scheduled()
    class TestScheduler {
      @Cron('* * * * * *')
      everySecond() {
        task();
      }
    }

    const app = createApp([http({ controllers: [] }), scheduler([TestScheduler])]);
    readyApp = await app.createRuntime();
    await readyApp.scheduler.startScheduler();
    expect(readyApp.scheduler.isSchedulerRunning()).toBe(true);

    await vi.advanceTimersByTimeAsync(1000);
    expect(task).toHaveBeenCalledOnce();
    await readyApp.shutdown();
    await vi.advanceTimersByTimeAsync(2000);
    expect(task).toHaveBeenCalledOnce();
    expect(() => readyApp?.scheduler.isSchedulerRunning()).toThrow(/disposed/);
  });

  it('works without schedulers option', async () => {
    const app = createApp([http({ controllers: [] })]);
    const localRuntimeApp = await app.createRuntime();

    expect(localRuntimeApp.shutdown).toBeDefined();
    await localRuntimeApp.shutdown();
  });
});
