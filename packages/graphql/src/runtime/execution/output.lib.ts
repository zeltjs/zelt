import type { GraphQLFieldResolver, GraphQLOutputType } from 'graphql';
import { defaultFieldResolver, getNullableType, isListType, isObjectType } from 'graphql';
import { completeListItem } from '../execution.errors';
import { observeNativePromise } from '../invocation/main';
import { hasDataProperty } from './record.lib';

// Both async functions and graphql-js probe then on their result. Keep data
// boxed until a selected field reads it.
class OutputData {
  constructor(readonly value: object) {}
}

const isObjectSource = (value: unknown) =>
  (value !== null && typeof value === 'object') || typeof value === 'function';

const readOutputProperty = (source: unknown, key: string): unknown =>
  isObjectSource(source) && hasDataProperty(source, key) ? Reflect.get(source, key) : undefined;

const protectData = (value: unknown): unknown =>
  isObjectSource(value) && !observeNativePromise(value) ? new OutputData(value) : value;

const protectObject = (value: unknown): unknown =>
  value instanceof Error ? value : protectData(value);

// Each realm has its own Array.prototype, whose default iterator is its values method.
const usesArrayValues = (rows: readonly unknown[]): boolean => {
  const iterator = rows[Symbol.iterator];
  if (iterator === Array.prototype.values) return true;
  let prototype = Reflect.getPrototypeOf(rows);
  while (prototype && !Array.isArray(prototype)) prototype = Reflect.getPrototypeOf(prototype);
  return (
    prototype !== null && Object.getOwnPropertyDescriptor(prototype, 'values')?.value === iterator
  );
};

export const projectOutput = (type: GraphQLOutputType, value: unknown): unknown => {
  const output = getNullableType(type);
  if (isListType(output) && Array.isArray(value)) {
    if (!usesArrayValues(value))
      return Array.from(value, (item: unknown) =>
        completeListItem(() => projectOutput(output.ofType, item)),
      );
    // A throwing indexed getter should fail only its own list item.
    return Array.from({ length: value.length }, (_, index) =>
      completeListItem(() => projectOutput(output.ofType, value[index])),
    );
  }
  return isObjectType(output) ? protectObject(value) : value;
};

export const resolveOutputField: GraphQLFieldResolver<unknown, unknown> = (
  parent,
  args,
  context,
  info,
) => {
  if (!(parent instanceof OutputData)) return defaultFieldResolver(parent, args, context, info);
  const source = parent.value;
  const field = readOutputProperty(source, info.fieldName);
  const project = (value: unknown) => projectOutput(info.returnType, value);
  if (typeof field !== 'function') return project(field);
  const result: unknown = Reflect.apply(field, source, [args, context, info]);
  return observeNativePromise(result) ? Promise.resolve(result).then(project) : project(result);
};
