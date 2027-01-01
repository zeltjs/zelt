import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { getExportedType } from './instance-type.lib';
import { getOrCreateProgram } from './program-cache.lib';

it('resolves class and type declarations through a source barrel', async () => {
  const cached = await getOrCreateProgram(resolve(__dirname, '../../tsconfig.json'));
  if (cached.isErr()) throw cached.error;
  const cls = getExportedType(cached.value, './src/runtime/index', 'CaptureStackError');
  const trace = getExportedType(cached.value, './src/runtime/index', 'StackTrace');
  expect(cls?.getProperty('name')).toBeDefined();
  expect(trace?.getProperty('error')).toBeDefined();
  expect(getExportedType(cached.value, './src/runtime/index', 'Missing')).toBeUndefined();
});
