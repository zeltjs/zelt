import { inspect } from 'node-inspect-extracted';
import type { LogContext } from '../logger.types';
import { safeStringify } from './safe-stringify.lib';

const formatError = (error: Error) => {
  try {
    return {
      name: error.name,
      message: error.message,
      raw: inspect(error, { depth: null, showHidden: true }),
    };
  } catch {
    return { name: 'Error', message: '', raw: '[Uninspectable Error]' };
  }
};

export const stringifyLog = (context: LogContext): string =>
  safeStringify(context, (holder, key, value) => {
    // toJSON runs before the replacer. Recover stored Errors without invoking getters twice.
    const original: unknown = Object.getOwnPropertyDescriptor(holder, key)?.value;
    if (original instanceof Error) return formatError(original);
    return value instanceof Error ? formatError(value) : value;
  });
