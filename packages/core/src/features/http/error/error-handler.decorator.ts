import { createInjectableClassDecorator } from '../../../kernel';

export const ErrorHandler = /* @__PURE__ */ createInjectableClassDecorator(
  { decorator: 'ErrorHandler' } as const,
  undefined,
  { unique: true },
);
