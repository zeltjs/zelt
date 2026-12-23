import { createMethodDecorator } from '@zeltjs/decorator-metadata';

import { ZeltDecoratorUsageError } from '../../../kernel';
import type { ScheduleOverlapPolicy } from '../scheduler.types';

type DayOfWeek = 'sunday' | 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday';

type WeeklyOptions = {
  readonly day: DayOfWeek;
  readonly hour: number;
  readonly minute?: number;
  readonly tz?: string;
  readonly overlap?: ScheduleOverlapPolicy;
};

const dayToCron: Record<DayOfWeek, string> = {
  sunday: '0',
  monday: '1',
  tuesday: '2',
  wednesday: '3',
  thursday: '4',
  friday: '5',
  saturday: '6',
};

/** @throws {E} */
export const Weekly = (options: WeeklyOptions) => {
  const minute = options.minute ?? 0;
  const cronDay = dayToCron[options.day];
  const cronExpression = `${minute} ${options.hour} * * ${cronDay}`;
  return createMethodDecorator(
    {
      decorator: 'Schedule' as const,
      cronExpression,
      ...(options.tz !== undefined ? { timezone: options.tz } : {}),
      ...(options.overlap !== undefined ? { overlap: options.overlap } : {}),
    } as const,
    {
      rejectStatic: () =>
        new ZeltDecoratorUsageError({ decoratorName: 'Weekly', reason: 'static_method' }),
    },
  );
};
