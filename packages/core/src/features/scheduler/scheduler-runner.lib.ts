import { Cron } from 'croner';

import type { ContextMode, ContextStorage, Lifecycle } from '../../kernel';
import { ContextRuntimeService, createContextStorage } from '../../kernel';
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

type JobRuns = { active: number };

type RunState = {
  readonly runContext: ContextStorage<symbol>;
  readonly contextRuntime: ContextRuntimeService;
  readonly activeRuns: Map<symbol, Promise<void>>;
  readonly byClass: WeakMap<SchedulerClass, Map<string | symbol, JobRuns>>;
};

type CreateCronJobParams = {
  readonly invoke: () => unknown;
  readonly jobContext: ScheduledJobContext;
  readonly overlap: ScheduleOverlapPolicy | undefined;
  readonly runs: RunState;
  readonly jobRuns: JobRuns;
  readonly callbacks: SchedulerRunnerCallbacks | undefined;
};

const createCronJob = ({
  invoke,
  jobContext,
  overlap,
  runs,
  jobRuns,
  callbacks,
}: CreateCronJobParams): Cron => {
  const cronOptions = jobContext.timezone !== undefined ? { timezone: jobContext.timezone } : {};
  const { runContext, contextRuntime, activeRuns } = runs;

  return new Cron(jobContext.cronExpression, cronOptions, () => {
    if (overlap === 'skip' && jobRuns.active > 0) {
      notifyOverlap(callbacks, jobContext);
      return;
    }

    jobRuns.active += 1;
    const runId = Symbol();
    const activeRun = Promise.resolve()
      .then(() => {
        const scope = contextRuntime.createScope();
        return scope.run(() => runContext.run(runId, invoke));
      })
      .then(
        () => {},
        (error: unknown) => notifyFailure(callbacks, jobContext, error),
      )
      .finally(() => {
        jobRuns.active -= 1;
        activeRuns.delete(runId);
      });
    activeRuns.set(runId, activeRun);
    return activeRun;
  });
};

/** @throws {ZeltLifecycleStateError} */
const registerSchedulerJobs = (
  schedulerClass: SchedulerClass,
  resolver: Resolver,
  runs: RunState,
  callbacks: SchedulerRunnerCallbacks | undefined,
  jobs: Cron[],
  jobInfos: JobInfo[],
): void => {
  if (!getScheduledMetadata(schedulerClass)) return;

  const instance = resolver.get(schedulerClass);
  const byMethod = runs.byClass.get(schedulerClass) ?? new Map<string | symbol, JobRuns>();
  runs.byClass.set(schedulerClass, byMethod);
  for (const schedule of getScheduleMetadata(schedulerClass)) {
    const method: unknown = Reflect.get(instance, schedule.methodName);
    if (typeof method !== 'function') continue;

    const jobRuns = byMethod.get(schedule.methodName) ?? { active: 0 };
    byMethod.set(schedule.methodName, jobRuns);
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
        runs,
        jobRuns,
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

/** @throws {TypeError} */
export const createSchedulerRunner = (
  schedulerClasses: readonly SchedulerClass[],
  resolver: Resolver,
  options?: SchedulerRunnerCallbacks & { readonly contextMode?: ContextMode },
): SchedulerRunner => {
  const jobs: Cron[] = [];
  const jobInfos: JobInfo[] = [];
  const runs: RunState = {
    runContext: createContextStorage<symbol>('zelt:scheduler-run'),
    contextRuntime: new ContextRuntimeService(options?.contextMode),
    activeRuns: new Map(),
    byClass: new WeakMap(),
  };
  let running = false;

  /** @throws {ZeltLifecycleStateError} */
  const startup = async (): Promise<void> => {
    if (running) return;

    for (const schedulerClass of schedulerClasses) {
      registerSchedulerJobs(schedulerClass, resolver, runs, options, jobs, jobInfos);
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
    const selfRunId = runs.runContext.get();
    const otherRuns: Promise<void>[] = [];
    for (const [id, run] of runs.activeRuns) {
      if (id !== selfRunId) otherRuns.push(run);
    }
    if (otherRuns.length > 0) await Promise.allSettled(otherRuns);
  };

  return {
    startup,
    shutdown,
    isRunning: (): boolean => running,
    getJobs: (): readonly JobInfo[] => jobInfos,
  };
};
