import { Injectable } from '../../../kernel';
import type { LogEntry } from '../logger.types';
import type { LoggerFormatter } from './formatter.types';
import { stringifyLog } from './stringify-log.lib';

@Injectable()
export class JsonlFormatter implements LoggerFormatter {
  format(entry: LogEntry): string {
    const { context, ...rest } = entry;
    return stringifyLog({ ...context, ...rest });
  }
}
