import { inspect } from 'node-inspect-extracted';
import type { LogContext } from '../logger.types';
import { safeStringify } from './safe-stringify.lib';

const isPlainRecord = (value: object): boolean => {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

export const stringifyLog = (context: LogContext): string => {
  const projected = new WeakMap<object, object>();

  // JSON.stringify invokes toJSON before its replacer, including on Error subclasses.
  const project = (value: unknown): unknown => {
    if (typeof value !== 'object' || value === null) return value;
    const existing = projected.get(value);
    if (existing) return existing;

    if (value instanceof Error) {
      const fields = {
        name: value.name,
        message: value.message,
        raw: inspect(value, { depth: null, showHidden: true }),
      };
      projected.set(value, fields);
      return fields;
    }

    if (Array.isArray(value)) {
      const items = new Array<unknown>(value.length);
      projected.set(value, items);
      value.forEach((item: unknown, index) => {
        items[index] = project(item);
      });
      return items;
    }

    if (!isPlainRecord(value)) return value;
    const record: Record<string, unknown> = { ...value };
    projected.set(value, record);
    Object.keys(record).forEach((key) => {
      record[key] = project(record[key]);
    });
    return record;
  };

  return safeStringify(project(context));
};
