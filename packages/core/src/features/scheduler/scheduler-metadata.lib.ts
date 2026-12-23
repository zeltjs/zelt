import { getClassMetadata } from '@zeltjs/decorator-metadata';
import { match, P } from 'ts-pattern';

import type { ScheduleOverlapPolicy } from './scheduler.types';

type ScheduleMetadata = {
  readonly methodName: string | symbol;
  readonly cronExpression: string;
  readonly timezone?: string;
  readonly overlap?: ScheduleOverlapPolicy;
};

const scheduledPattern = { decorator: 'Scheduled' as const };

const schedulePattern = {
  decorator: 'Schedule' as const,
  cronExpression: P.string,
  timezone: /* @__PURE__ */ P.optional(P.string),
  overlap: /* @__PURE__ */ P.optional(/* @__PURE__ */ P.union('allow', 'skip')),
};

/** @throws {ZeltLifecycleStateError} */
export const getScheduledMetadata = (cls: object): true | undefined => {
  const meta = getClassMetadata(cls);
  if (!meta) return undefined;
  for (const p of meta.props) {
    const found = match(p)
      .with(scheduledPattern, () => true as const)
      .otherwise(() => false);
    if (found) return true;
  }
  return undefined;
};

/** @throws {ZeltLifecycleStateError} */
export const getScheduleMetadata = (cls: object): readonly ScheduleMetadata[] => {
  const meta = getClassMetadata(cls);
  if (!meta) return [];
  const result: ScheduleMetadata[] = [];
  for (const m of meta.methods) {
    for (const p of m.props) {
      const entry = match(p)
        .with(schedulePattern, (s): ScheduleMetadata => {
          return {
            methodName: m.name,
            cronExpression: s.cronExpression,
            ...(s.timezone !== undefined ? { timezone: s.timezone } : {}),
            ...(s.overlap !== undefined ? { overlap: s.overlap } : {}),
          };
        })
        .otherwise(() => undefined);
      if (entry) result.push(entry);
    }
  }
  return result;
};
