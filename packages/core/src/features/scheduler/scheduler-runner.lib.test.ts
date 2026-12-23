import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import { LoggerService } from '../../built-in-service';
import { http } from '../http/http.feature';
import { Controller } from '../http/routing/controller.decorator';
import { Get } from '../http/routing/http-method.decorator';
import { Cron } from './schedule/cron.decorator';
import { Every } from './schedule/every.decorator';
import { Scheduled } from './schedule/scheduled.decorator';
import type { SchedulerCapabilities } from './scheduler.feature';
import { scheduler } from './scheduler.feature';

@Controller('/')
class NoopController {
  @Get('/health')
  health() {
    return { ok: true };
  }
}

describe('SchedulerRunner', () => {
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
      await readyApp.scheduler.stopScheduler();
      await readyApp.shutdown();
      readyApp = undefined;
    }
    vi.useRealTimers();
  });

  it('starts and stops scheduler jobs', async () => {
    const taskFn = vi.fn();

    @Scheduled()
    class TestScheduler {
      @Cron('* * * * * *')
      everySecond() {
        taskFn();
      }
    }

    const app = createApp([http({ controllers: [NoopController] }), scheduler([TestScheduler])]);
    readyApp = await app.createRuntime();

    expect(readyApp.scheduler.isSchedulerRunning()).toBe(false);

    await readyApp.scheduler.startScheduler();

    expect(readyApp.scheduler.isSchedulerRunning()).toBe(true);
    expect(readyApp.scheduler.getSchedulerJobs()).toHaveLength(1);
    expect(readyApp.scheduler.getSchedulerJobs()[0]).toEqual({
      name: 'everySecond',
      cronExpression: '* * * * * *',
      timezone: undefined,
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(taskFn).toHaveBeenCalledTimes(1);

    await readyApp.scheduler.stopScheduler();

    expect(readyApp.scheduler.isSchedulerRunning()).toBe(false);
  });

  it('executes scheduled method', async () => {
    const taskFn = vi.fn();

    @Scheduled()
    class TestScheduler {
      @Cron('* * * * * *')
      everySecond() {
        taskFn();
      }
    }

    const app = createApp([http({ controllers: [NoopController] }), scheduler([TestScheduler])]);
    readyApp = await app.createRuntime();
    await readyApp.scheduler.startScheduler();

    await vi.advanceTimersByTimeAsync(1000);
    expect(taskFn).toHaveBeenCalledTimes(1);

    await readyApp.scheduler.stopScheduler();
  });

  it('respects timezone setting', async () => {
    @Scheduled()
    class TestScheduler {
      @Cron('0 9 * * *', { tz: 'Asia/Tokyo' })
      tokyoMorning() {}
    }

    const app = createApp([http({ controllers: [NoopController] }), scheduler([TestScheduler])]);
    readyApp = await app.createRuntime();

    expect(readyApp.scheduler.isSchedulerRunning()).toBe(false);

    await readyApp.scheduler.startScheduler();

    expect(readyApp.scheduler.isSchedulerRunning()).toBe(true);
    expect(readyApp.scheduler.getSchedulerJobs()).toHaveLength(1);
    expect(readyApp.scheduler.getSchedulerJobs()[0]).toEqual({
      name: 'tokyoMorning',
      cronExpression: '0 9 * * *',
      timezone: 'Asia/Tokyo',
    });

    await readyApp.scheduler.stopScheduler();

    expect(readyApp.scheduler.isSchedulerRunning()).toBe(false);
  });

  it('inherits schedules from an undecorated base and honors method overrides', async () => {
    const calls: string[] = [];
    abstract class Tasks {
      readonly label = 'base';
      @Cron('* * * * * *')
      inherited() {
        calls.push(this.label);
      }
      @Cron('* * * * * *')
      removed() {
        calls.push('removed');
      }
      @Cron('* * * * * *')
      replaced() {
        calls.push('parent');
      }
    }
    @Scheduled()
    class ChildTasks extends Tasks {
      override removed() {
        calls.push('unrouted');
      }
      @Cron('*/2 * * * * *')
      override replaced() {
        calls.push('child');
      }
    }
    readyApp = await createApp([scheduler([ChildTasks])]).createRuntime();
    await readyApp.scheduler.startScheduler();
    expect(readyApp.scheduler.getSchedulerJobs()).toEqual([
      { name: 'replaced', cronExpression: '*/2 * * * * *', timezone: undefined },
      { name: 'inherited', cronExpression: '* * * * * *', timezone: undefined },
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual(['base']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.filter((call) => call === 'base')).toHaveLength(2);
    expect(calls.filter((call) => call === 'child')).toHaveLength(1);
    expect(calls).not.toContain('parent');
    expect(calls).not.toContain('removed');
    expect(calls).not.toContain('unrouted');
  });

  it('does not inherit the Scheduled class decorator', async () => {
    const calls: string[] = [];
    @Scheduled()
    class ParentTasks {
      @Cron('* * * * * *')
      tick() {
        calls.push('tick');
      }
    }
    class UnscheduledChild extends ParentTasks {}
    readyApp = await createApp([scheduler([UnscheduledChild])]).createRuntime();
    await readyApp.scheduler.startScheduler();
    expect(readyApp.scheduler.getSchedulerJobs()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual([]);
  });

  it('catches async rejections, logs them through LoggerService, and keeps running subsequent ticks', async () => {
    let attempts = 0;
    const failure = new Error('async relay failed');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    @Scheduled()
    class FailingAsyncScheduler {
      @Cron('* * * * * *')
      async relay() {
        attempts += 1;
        if (attempts === 1) {
          throw failure;
        }
      }
    }

    try {
      const runtime = await createApp([scheduler([FailingAsyncScheduler])]).createRuntime();
      readyApp = runtime;
      const logger = await runtime.get(LoggerService);
      const errorSpy = vi.spyOn(logger, 'error');
      await runtime.scheduler.startScheduler();

      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(1000);

      expect(attempts).toBe(2);
      expect(unhandled).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith('Scheduled job failed', {
        schedulerName: 'FailingAsyncScheduler',
        jobName: 'relay',
        cronExpression: '* * * * * *',
        error: failure,
      });

      const output = logSpy.mock.calls.map((call) => call.join(' ')).join('\n');
      expect(output).toContain('Scheduled job failed');
      expect(output).toContain('FailingAsyncScheduler');
      expect(output).toContain('relay');
      expect(output).toContain('async relay failed');
    } finally {
      process.off('unhandledRejection', unhandled);
      logSpy.mockRestore();
    }
  });

  it('catches synchronous throws, logs them through LoggerService, and keeps running subsequent ticks', async () => {
    let attempts = 0;
    const failure = new Error('sync boom');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    @Scheduled()
    class FailingSyncScheduler {
      @Cron('* * * * * *')
      tick() {
        attempts += 1;
        if (attempts === 1) {
          throw failure;
        }
      }
    }

    try {
      const runtime = await createApp([scheduler([FailingSyncScheduler])]).createRuntime();
      readyApp = runtime;
      const logger = await runtime.get(LoggerService);
      const errorSpy = vi.spyOn(logger, 'error');
      await runtime.scheduler.startScheduler();

      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(1000);

      expect(attempts).toBe(2);
      expect(errorSpy).toHaveBeenCalledWith('Scheduled job failed', {
        schedulerName: 'FailingSyncScheduler',
        jobName: 'tick',
        cronExpression: '* * * * * *',
        error: failure,
      });

      const output = logSpy.mock.calls.map((call) => call.join(' ')).join('\n');
      expect(output).toContain('Scheduled job failed');
      expect(output).toContain('FailingSyncScheduler');
      expect(output).toContain('tick');
      expect(output).toContain('sync boom');
    } finally {
      logSpy.mockRestore();
    }
  });

  it('allows overlapping runs by default when a previous run is still active', async () => {
    const releases: (() => void)[] = [];
    let started = 0;

    @Scheduled()
    class OverlappingScheduler {
      @Every({ seconds: 1 })
      async work() {
        started += 1;
        await new Promise<void>((resolve) => {
          releases.push(resolve);
        });
      }
    }

    readyApp = await createApp([scheduler([OverlappingScheduler])]).createRuntime();
    await readyApp.scheduler.startScheduler();

    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);

    expect(started).toBe(2);

    for (const release of releases) release();
  });

  it('skips overlapping runs when overlap is "skip", logs a warning, and resumes after completion', async () => {
    let releaseFirst: (() => void) | undefined;
    let started = 0;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    @Scheduled()
    class NonOverlappingScheduler {
      @Every({ seconds: 1, overlap: 'skip' })
      async relay() {
        started += 1;
        if (started === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
      }
    }

    try {
      readyApp = await createApp([scheduler([NonOverlappingScheduler])]).createRuntime();
      await readyApp.scheduler.startScheduler();

      await vi.advanceTimersByTimeAsync(1000);
      expect(started).toBe(1);

      // Next tick fires while first run is still in progress and must be skipped.
      await vi.advanceTimersByTimeAsync(1000);
      expect(started).toBe(1);

      const output = logSpy.mock.calls.map((call) => call.join(' ')).join('\n');
      expect(output).toContain('Scheduled job skipped');
      expect(output).toContain('NonOverlappingScheduler');
      expect(output).toContain('relay');

      releaseFirst?.();
      await Promise.resolve();

      await vi.advanceTimersByTimeAsync(1000);
      expect(started).toBe(2);
    } finally {
      releaseFirst?.();
      logSpy.mockRestore();
    }
  });

  it('releases overlap protection after a rejected run even when the logger throws', async () => {
    let attempts = 0;
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {
      throw new Error('logger transport failed');
    });

    @Scheduled()
    class ResilientScheduler {
      @Cron('* * * * * *', { overlap: 'skip' })
      async work() {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('first run failed');
        }
      }
    }

    try {
      readyApp = await createApp([scheduler([ResilientScheduler])]).createRuntime();
      await readyApp.scheduler.startScheduler();

      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(1000);

      expect(attempts).toBe(2);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
      logSpy.mockRestore();
    }
  });

  it.each(['sync', 'async'] as const)(
    'allows a job to stop scheduling and wait only for other runs in %s mode',
    async (contextMode) => {
      const other = Promise.withResolvers<void>();
      const self = Promise.withResolvers<void>();
      const events: string[] = [];

      @Scheduled()
      class SelfStoppingScheduler {
        @Cron('1 * * * * *')
        async otherJob() {
          events.push('other started');
          await other.promise;
          events.push('other finished');
        }

        @Every({ seconds: 2 })
        async stop() {
          if (contextMode === 'async') await Promise.resolve();
          await runtime.scheduler.stopScheduler();
          events.push('self stopped');
          await self.promise;
          events.push('self finished');
        }
      }

      const runtime = await createApp([scheduler([SelfStoppingScheduler])], {
        contextMode,
      }).createRuntime();
      readyApp = runtime;
      await runtime.scheduler.startScheduler();
      try {
        await vi.advanceTimersByTimeAsync(2000);
        expect(runtime.scheduler.isSchedulerRunning()).toBe(false);
        expect(events).toEqual(['other started']);
        other.resolve();
        await vi.advanceTimersByTimeAsync(2000);
        expect(events).toEqual(['other started', 'other finished', 'self stopped']);

        const stopped = runtime.scheduler
          .stopScheduler()
          .then(() => events.push('external stopped'));
        readyApp = undefined;
        const shutdown = runtime.shutdown().then(() => events.push('shutdown'));
        await vi.advanceTimersByTimeAsync(0);
        expect(events).toEqual(['other started', 'other finished', 'self stopped']);
        self.resolve();
        await Promise.all([stopped, shutdown]);
        expect(events[3]).toBe('self finished');
      } finally {
        other.resolve();
        self.resolve();
      }
    },
  );

  it('keeps skip protection across a restart while the previous run drains', async () => {
    const release = Promise.withResolvers<void>();
    let started = 0;

    @Scheduled()
    class RestartScheduler {
      @Every({ seconds: 1, overlap: 'skip' })
      async work() {
        started += 1;
        await release.promise;
      }
    }

    readyApp = await createApp([scheduler([RestartScheduler])]).createRuntime();
    const { scheduler: jobs } = readyApp;
    await jobs.startScheduler();
    await vi.advanceTimersByTimeAsync(1000);
    const stopping = jobs.stopScheduler();
    try {
      expect(jobs.isSchedulerRunning()).toBe(false);
      const starting = jobs.startScheduler();
      expect(jobs.isSchedulerRunning()).toBe(true);
      await starting;
      await vi.advanceTimersByTimeAsync(1000);
      expect(started).toBe(1);
    } finally {
      release.resolve();
      await stopping;
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(started).toBe(2);
  });

  it('drains active runs for both stopScheduler() callers and does not duplicate jobs across restarts', async () => {
    const events: string[] = [];
    let releaseWork: (() => void) | undefined;

    @Scheduled()
    class DrainScheduler {
      @Cron('* * * * * *')
      async work() {
        events.push('work-started');
        await new Promise<void>((resolve) => {
          releaseWork = resolve;
        });
        events.push('work-finished');
      }
    }

    readyApp = await createApp([scheduler([DrainScheduler])]).createRuntime();
    await readyApp.scheduler.startScheduler();
    expect(readyApp.scheduler.getSchedulerJobs()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(events).toEqual(['work-started']);

    const stopping = readyApp.scheduler.stopScheduler().then(() => {
      events.push('scheduler-stopped');
    });

    const second = readyApp.scheduler.stopScheduler().then(() => {
      events.push('second-stopped');
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(events).toEqual(['work-started']);
    } finally {
      releaseWork?.();
    }
    await Promise.all([stopping, second]);

    expect(events.slice(0, 2)).toEqual(['work-started', 'work-finished']);
    expect(events.slice(2).sort()).toEqual(['scheduler-stopped', 'second-stopped']);
    expect(readyApp.scheduler.isSchedulerRunning()).toBe(false);
    expect(readyApp.scheduler.getSchedulerJobs()).toEqual([]);

    await readyApp.scheduler.startScheduler();
    expect(readyApp.scheduler.getSchedulerJobs()).toHaveLength(1);
  });
});
