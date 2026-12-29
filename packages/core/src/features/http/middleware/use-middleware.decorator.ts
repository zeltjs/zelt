import type { ClassDecoratorFn, MethodDecoratorFn } from '@zeltjs/decorator-metadata';
import {
  createClassDecorator,
  createMethodDecorator,
  dispatchClassOrMethodDecorator,
} from '@zeltjs/decorator-metadata';

import { ZeltDecoratorUsageError } from '../../../kernel';
import type { MiddlewareInput } from './middleware.types';

/** @throws {E} */
export const UseMiddleware = (
  middleware: MiddlewareInput,
): ClassDecoratorFn & MethodDecoratorFn => {
  const props = {
    decorator: 'UseMiddleware' as const,
    middlewares: [middleware],
  };
  const classDecorate = createClassDecorator(props);
  const methodDecorate = createMethodDecorator(props, {
    rejectStatic: () =>
      new ZeltDecoratorUsageError({ decoratorName: 'UseMiddleware', reason: 'static_method' }),
  });

  return dispatchClassOrMethodDecorator(classDecorate, methodDecorate);
};
