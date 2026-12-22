import { createMethodDecorator } from '@zeltjs/decorator-metadata';

import { ZeltDecoratorUsageError } from '../../../kernel';
import type { ScheduleOverlapPolicy } from '../scheduler.types';

type EveryOptions =
  | {
      readonly minutes: number;
      readonly seconds?: never;
      readonly overlap?: ScheduleOverlapPolicy;
    }
  | {
      readonly seconds: number;
      readonly minutes?: never;
      readonly overlap?: ScheduleOverlapPolicy;
    };

/** @throws {E} */
export const Every = (options: EveryOptions) => {
  const cronExpression =
    options.seconds !== undefined
      ? `*/${options.seconds} * * * * *`
      : `*/${options.minutes} * * * *`;
  return createMethodDecorator(
    {
      decorator: 'Schedule' as const,
      cronExpression,
      ...(options.overlap !== undefined ? { overlap: options.overlap } : {}),
    } as const,
    {
      rejectStatic: () =>
        new ZeltDecoratorUsageError({ decoratorName: 'Every', reason: 'static_method' }),
    },
  );
};
