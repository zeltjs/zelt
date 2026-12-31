// Separate fetch implementations and realms do not share Response.prototype.
export const isWebResponse = (value: unknown): value is Response =>
  value instanceof Response ||
  (typeof value === 'object' &&
    value !== null &&
    Object.prototype.toString.call(value) === '[object Response]' &&
    typeof Reflect.get(value, 'status') === 'number' &&
    typeof Reflect.get(value, 'clone') === 'function' &&
    typeof Reflect.get(value, 'arrayBuffer') === 'function');
