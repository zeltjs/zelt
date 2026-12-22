import { Cron } from 'croner';

import type { Lifecycle } from '../../kernel';
import type { ScheduleOverlapPolicy, SchedulerClass } from './scheduler.types';
import { getScheduledMetadata, getScheduleMetadata } from './scheduler-metadata.lib';

type Resolver = { get: <T extends object>(cls: new (...args: never[]) => T) => T };

export type JobInfo = {
  readonly name: string;
  readonly cronExpression: string;
  readonly timezone: string | undefined;
};

export type ScheduledJobContext = {
  readonly schedulerName: string;
  readonly jobName: string;
  readonly cronExpression: string;
  readonly timezone: string | undefined;
};

export type SchedulerRunnerCallbacks = {
  readonly onFailure?: (context: ScheduledJobContext, error: unknown) => void;
  readonly onOverlap?: (context: ScheduledJobContext) => void;
};

export type SchedulerRunner = Lifecycle & {
  readonly isRunning: () => boolean;
  readonly getJobs: () => readonly JobInfo[];
};

const notifyOverlap = (
  callbacks: SchedulerRunnerCallbacks | undefined,
  jobContext: ScheduledJobContext,
): void => {
  try {
    callbacks?.onOverlap?.(jobContext);
  } catch {
    // A throwing overlap callback must not crash croner's timer callback.
  }
};

const notifyFailure = (
  callbacks: SchedulerRunnerCallbacks | undefined,
  jobContext: ScheduledJobContext,
  error: unknown,
): void => {
  try {
    callbacks?.onFailure?.(jobContext, error);
  } catch {
    // A throwing failure handler must not reject the scheduled run.
  }
};

type CreateCronJobParams = {
  readonly invoke: () => unknown;
  readonly jobContext: ScheduledJobContext;
  readonly overlap: ScheduleOverlapPolicy | undefined;
  readonly activeRuns: Set<Promise<void>>;
  readonly callbacks: SchedulerRunnerCallbacks | undefined;
};

const createCronJob = ({
  invoke,
  jobContext,
  overlap,
  activeRuns,
  callbacks,
}: CreateCronJobParams): Cron => {
  const cronOptions = jobContext.timezone !== undefined ? { timezone: jobContext.timezone } : {};
  let activeJobRuns = 0;

  return new Cron(jobContext.cronExpression, cronOptions, () => {
    if (overlap === 'skip' && activeJobRuns > 0) {
      notifyOverlap(callbacks, jobContext);
      return;
    }

    activeJobRuns += 1;
    let activeRun: Promise<void>;
    activeRun = Promise.resolve()
      .then(invoke)
      .then(
        () => {},
        (error: unknown) => notifyFailure(callbacks, jobContext, error),
      )
      .finally(() => {
        activeJobRuns -= 1;
        activeRuns.delete(activeRun);
      });
    activeRuns.add(activeRun);
    return activeRun;
  });
};

/** @throws {ZeltLifecycleStateError} */
const registerSchedulerJobs = (
  schedulerClass: SchedulerClass,
  resolver: Resolver,
  activeRuns: Set<Promise<void>>,
  callbacks: SchedulerRunnerCallbacks | undefined,
  jobs: Cron[],
  jobInfos: JobInfo[],
): void => {
  if (!getScheduledMetadata(schedulerClass)) return;

  const instance = resolver.get(schedulerClass);
  for (const schedule of getScheduleMetadata(schedulerClass)) {
    const method: unknown = Reflect.get(instance, schedule.methodName);
    if (typeof method !== 'function') continue;

    const jobName = String(schedule.methodName);
    const jobContext: ScheduledJobContext = {
      schedulerName: schedulerClass.name,
      jobName,
      cronExpression: schedule.cronExpression,
      timezone: schedule.timezone,
    };
    const invoke = (): unknown => {
      const result: unknown = method.call(instance);
      return result;
    };

    jobs.push(
      createCronJob({
        invoke,
        jobContext,
        overlap: schedule.overlap,
        activeRuns,
        callbacks,
      }),
    );
    jobInfos.push({
      name: jobName,
      cronExpression: schedule.cronExpression,
      timezone: schedule.timezone,
    });
  }
};

export const createSchedulerRunner = (
  schedulerClasses: readonly SchedulerClass[],
  resolver: Resolver,
  callbacks?: SchedulerRunnerCallbacks,
): SchedulerRunner => {
  const jobs: Cron[] = [];
  const jobInfos: JobInfo[] = [];
  const activeRuns = new Set<Promise<void>>();
  let running = false;

  /** @throws {ZeltLifecycleStateError} */
  const startup = async (): Promise<void> => {
    if (running) return;

    for (const schedulerClass of schedulerClasses) {
      registerSchedulerJobs(schedulerClass, resolver, activeRuns, callbacks, jobs, jobInfos);
    }

    running = true;
  };

  const shutdown = async (): Promise<void> => {
    for (const job of jobs) {
      job.stop();
    }
    jobs.length = 0;
    jobInfos.length = 0;
    running = false;
    if (activeRuns.size > 0) {
      await Promise.allSettled(activeRuns);
    }
  };

  return {
    startup,
    shutdown,
    isRunning: (): boolean => running,
    getJobs: (): readonly JobInfo[] => jobInfos,
  };
};
