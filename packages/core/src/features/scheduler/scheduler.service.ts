import { Container } from '@needle-di/core';
import { LoggerService } from '../../built-in-service';
import { ContextRuntimeService, Injectable, inject, LifecycleManager, resolve } from '../../kernel';
import type { SchedulerClass } from './scheduler.types';
import type { SchedulerRunner } from './scheduler-runner.lib';
import { createSchedulerRunner } from './scheduler-runner.lib';

export type { SchedulerRunner } from './scheduler-runner.lib';

@Injectable()
export class SchedulerService {
  // Ledger of runners this service must release on shutdown; registering the
  // lifecycle in the constructor keeps it inside the resolve→startupPending
  // contract of AppBootstrap.get, so no manual startupPending call is needed.
  private readonly runners: SchedulerRunner[] = [];

  constructor(
    private readonly container: Container = inject(Container),
    lifecycleManager: LifecycleManager = inject(LifecycleManager),
    private readonly logger: LoggerService = inject(LoggerService),
    private readonly contextRuntime: ContextRuntimeService = inject(ContextRuntimeService),
  ) {
    lifecycleManager.register({
      startup: (): void => {},
      shutdown: async (): Promise<void> => {
        for (const runner of this.runners) {
          await runner.shutdown();
        }
      },
    });
  }

  createRunner(schedulers: readonly SchedulerClass[]): SchedulerRunner {
    const resolver = {
      get: <T extends object>(cls: new (...args: never[]) => T): T => resolve(this.container, cls),
    };
    const runner = createSchedulerRunner(schedulers, resolver, {
      contextMode: this.contextRuntime.mode,
      onFailure: ({ schedulerName, jobName, cronExpression }, error) => {
        this.logger.error('Scheduled job failed', {
          schedulerName,
          jobName,
          cronExpression,
          error,
        });
      },
      onOverlap: ({ schedulerName, jobName, cronExpression }) => {
        this.logger.warn('Scheduled job skipped because previous run is still active', {
          schedulerName,
          jobName,
          cronExpression,
        });
      },
    });
    this.runners.push(runner);
    return runner;
  }
}
