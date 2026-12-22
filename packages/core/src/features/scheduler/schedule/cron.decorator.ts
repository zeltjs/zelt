import { createMethodDecorator } from '@zeltjs/decorator-metadata';

import { ZeltDecoratorUsageError } from '../../../kernel';
import type { ScheduleOverlapPolicy } from '../scheduler.types';

type CronOptions = {
  readonly tz?: string;
  readonly overlap?: ScheduleOverlapPolicy;
};

/** @throws {E} */
export const Cron = (expression: string, options?: CronOptions) =>
  createMethodDecorator(
    {
      decorator: 'Schedule' as const,
      cronExpression: expression,
      ...(options?.tz !== undefined ? { timezone: options.tz } : {}),
      ...(options?.overlap !== undefined ? { overlap: options.overlap } : {}),
    } as const,
    {
      rejectStatic: () =>
        new ZeltDecoratorUsageError({ decoratorName: 'Cron', reason: 'static_method' }),
    },
  );
