export type SchedulerClass = new (...args: never[]) => object;

export type ScheduleOverlapPolicy = 'allow' | 'skip';
