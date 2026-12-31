import type { HttpExecutionResult, MiddlewareInstance, Next } from '@zeltjs/core';
import { inject, Middleware } from '@zeltjs/core';

import type { DatabaseService } from './database.service';

type DatabaseServiceClass<T> = new (...args: never[]) => DatabaseService<T>;

type TransactionMiddlewareClass = new () => MiddlewareInstance;

// A database transaction rolls back only when its callback rejects.
class Rollback extends Error {
  constructor(readonly result: Extract<HttpExecutionResult, { kind: 'thrown' }>) {
    super('HTTP execution failed', { cause: result.error });
  }
}

export function createTransactionMiddleware<T>(
  serviceClass: DatabaseServiceClass<T>,
): TransactionMiddlewareClass {
  @Middleware
  class TransactionMiddleware implements MiddlewareInstance {
    constructor(private service: DatabaseService<T> = inject(serviceClass)) {}

    async use(next: Next): Promise<HttpExecutionResult> {
      try {
        return await this.service.withTransaction(async () => {
          const result = await next();
          if (result.kind === 'thrown') throw new Rollback(result);
          return result;
        });
      } catch (error) {
        if (error instanceof Rollback) return error.result;
        throw error;
      }
    }
  }
  return TransactionMiddleware;
}
