import { Cron } from 'croner';

import type { Lifecycle } from '../../kernel';
import type { SchedulerClass } from './scheduler.types';
import { getScheduledMetadata, getScheduleMetadata } from './scheduler-metadata.lib';

type Resolver = { get: <T extends object>(cls: new (...args: never[]) => T) => T };

export type JobInfo = {
  readonly name: string;
  readonly cronExpression: string;
  readonly timezone: string | undefined;
};

export type SchedulerRunner = Lifecycle & {
  readonly isRunning: () => boolean;
  readonly getJobs: () => readonly JobInfo[];
};

type JobFailure = {
  readonly scheduler: string;
  readonly jobName: string;
  readonly cronExpression: string;
  readonly error: unknown;
};

const runJob = async (run: () => unknown, onFailure: (error: unknown) => void): Promise<void> => {
  try {
    await run();
  } catch (error) {
    try {
      onFailure(error);
    } catch {
      // A failed log write must not turn the job failure into an unhandled rejection.
    }
  }
};

export const createSchedulerRunner = (
  schedulerClasses: readonly SchedulerClass[],
  resolver: Resolver,
  onFailure: (failure: JobFailure) => void,
): SchedulerRunner => {
  const jobs: Cron[] = [];
  const jobInfos: JobInfo[] = [];
  let running = false;

  /** @throws {ZeltLifecycleStateError} */
  const startup = async (): Promise<void> => {
    if (running) return;

    for (const schedulerClass of schedulerClasses) {
      if (!getScheduledMetadata(schedulerClass)) {
        continue;
      }

      const instance = resolver.get(schedulerClass);
      const schedules = getScheduleMetadata(schedulerClass);

      for (const schedule of schedules) {
        const methodName = schedule.methodName;
        const method: unknown = Reflect.get(instance, methodName);

        if (typeof method !== 'function') {
          continue;
        }

        const { cronExpression, timezone } = schedule;
        const cronOptions = timezone !== undefined ? { timezone } : {};
        const jobName = String(methodName);
        const job = new Cron(cronExpression, cronOptions, () =>
          runJob(
            () => method.call(instance),
            (error) =>
              onFailure({ scheduler: schedulerClass.name, jobName, cronExpression, error }),
          ),
        );

        jobs.push(job);
        jobInfos.push({ name: jobName, cronExpression, timezone });
      }
    }

    running = true;
  };

  const shutdown = async (): Promise<void> => {
    for (const job of jobs) {
      job.stop();
    }
    jobs.length = 0;
    running = false;
  };

  const isRunning = (): boolean => running;

  const getJobs = (): readonly JobInfo[] => jobInfos;

  return { startup, shutdown, isRunning, getJobs };
};
