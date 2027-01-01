import { JwtMiddleware } from '@zeltjs/auth-jwt';
import type { HttpReply, HttpStatusCode, Next } from '@zeltjs/core';
import {
  Authorized,
  BadRequestException,
  Controller,
  ErrorHandler,
  Get,
  HTTPException,
  http,
  Middleware,
  Post,
  request,
  response,
  UnsupportedMediaTypeException,
  ValidationFailedException,
} from '@zeltjs/core';
import { RateLimitMiddleware } from '@zeltjs/rate-limit';
import * as v from 'valibot';

export const Order = v.object({ id: v.string() });

@ErrorHandler
export class AppErrors {
  onError(error: Error) {
    if (error instanceof ValidationFailedException)
      return response()
        .status(400)
        .json({ code: 'INVALID_INPUT' as const });
    if (error instanceof BadRequestException)
      return response()
        .status(400)
        .json({ code: 'BAD_BODY' as const });
    if (error instanceof UnsupportedMediaTypeException)
      return response()
        .status(415)
        .json({ code: 'BAD_MEDIA' as const });
    return response()
      .status(500)
      .json({ code: 'FAILURE' as const });
  }
}

@ErrorHandler
export class Conflict {
  onError(error: Error) {
    if (error.message === 'conflict')
      return response()
        .status(409)
        .json({ code: 'CONFLICT' as const });
    return undefined;
  }
}

@Middleware
export class Maintenance {
  use(next: Next) {
    if (request().header('maintenance'))
      return response()
        .status(503)
        .json({ code: 'OFFLINE' as const });
    return next();
  }
}

@Controller('/orders')
export class Orders {
  @Post('/')
  @Authorized(['member'])
  async create(req = request(Order)) {
    return response()
      .status(201)
      .json(await req.body());
  }
}

@Controller('/external')
export class External {
  @Get('/raw') raw() {
    return new Response('from proxy', { status: 202 });
  }
  @Get('/dynamic') dynamic(): unknown {
    return new Response('dynamic', { status: 203 });
  }
  @Get('/throw') fail(): never {
    throw new HTTPException(410, { message: 'gone' });
  }
}

export const api = http({
  path: '/api',
  middlewares: [Maintenance],
  errorHandlers: [AppErrors],
  children: [
    http({
      controllers: [Orders],
      middlewares: [
        JwtMiddleware,
        RateLimitMiddleware.with({ limit: 60, windowSec: 60, key: 'ip' }),
      ],
      errorHandlers: [Conflict],
    }),
  ],
});
export const root = http({ children: [api, http({ controllers: [External] })] });

@Controller('/boundary')
export class Boundary {
  @Get('/') fail(): never {
    throw new Error('inner');
  }
  @Post('/') async read(req = request(Order)) {
    return req.body();
  }
}

@Middleware
export class Parent {
  use(next: Next) {
    if (request().header('fail')) throw new Error('parent');
    return next();
  }
}

@ErrorHandler
export class Terminal {
  onError() {
    return response()
      .status(422)
      .json({ code: 'INNER' as const });
  }
}
@ErrorHandler
export class Rethrow {
  onError(error: Error): never {
    throw error;
  }
}
@ErrorHandler
export class AsyncRethrow {
  async onError(error: Error): Promise<never> {
    throw error;
  }
}
export const boundaries = http({
  children: [
    http({
      path: '/outer',
      middlewares: [Parent],
      children: [http({ controllers: [Boundary], errorHandlers: [Terminal] })],
    }),
    http({ path: '/sync', controllers: [Boundary], errorHandlers: [Rethrow, Terminal] }),
    http({ path: '/async', controllers: [Boundary], errorHandlers: [AsyncRethrow, Terminal] }),
    http({
      path: '/handled',
      errorHandlers: [Conflict, AppErrors],
      children: [http({ controllers: [Boundary], errorHandlers: [Rethrow, Terminal] })],
    }),
  ],
});

@ErrorHandler
class Observe {
  onError(): void {}
}

@Middleware
export class StreamText {
  use(next: Next) {
    if (request().header('stream'))
      return response()
        .status(202)
        .streamText(async (writer) => {
          await writer.write('ok');
        });
    return next();
  }
}

@Controller('/counts')
export class Counts {
  @Get('/') list(): Record<string, number> {
    return { count: 1 };
  }
  @Post('/') create() {
    return response().status(201).json<Record<string, number>>({ count: 1 });
  }
  @Get('/events') events() {
    return response().sse(async (writer) => {
      await writer.writeSSE({ data: 'ok' });
    });
  }
  @Get('/bytes') bytes() {
    return response().stream(async (writer) => {
      await writer.write(new Uint8Array([1]));
    });
  }
}
export const counts = http({
  controllers: [Counts],
  middlewares: [StreamText],
  errorHandlers: [Observe, Terminal],
});

@Controller('/opaque-body')
export class OpaqueBody {
  @Post('/')
  create() {
    return response().status(201).json<unknown>({ id: 1 });
  }

  @Get('/')
  dynamic(): HttpReply<unknown, HttpStatusCode> {
    return response().status(201).json<unknown>({ id: 1 });
  }
}

@Middleware
export class BinaryBodyMiddleware {
  use(next: Next) {
    if (request().header('binary'))
      return response()
        .status(202)
        .body(new Uint8Array([1, 2, 3]));
    return next();
  }
}

@Controller('/bin-only')
export class BinOnly {
  @Get('/')
  ok() {
    return { ok: true };
  }
}

@Controller('/wire-edge')
export class WireEdge {
  @Get('/empty-type')
  // biome-ignore lint/complexity/noBannedTypes: intentional regression test for empty structural type {}
  emptyType(): {} {
    return 'ok';
  }

  @Get('/empty-json')
  emptyJson() {
    // biome-ignore lint/complexity/noBannedTypes: intentional regression test for empty structural type {}
    return response().status(200).json<{}>('ok');
  }

  @Get('/mixed')
  mixed() {
    if (request().header('proxy')) return Response.json({ fromProxy: true });
    return response().json('ok');
  }
}
