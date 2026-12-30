import assert from 'node:assert/strict';

if (typeof Symbol.metadata !== 'symbol') {
  await assert.rejects(import('./build/app.js'), {
    name: 'TypeError',
    message: /method.*greet.*Symbol\.metadata/,
  });
}
