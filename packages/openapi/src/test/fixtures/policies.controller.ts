import { Controller, ErrorHandler, Get, Middleware, response, SkipMiddleware } from '@zeltjs/core';

@Middleware
export class Session {
  /** @throws {TypeError} */
  async use() {
    return response()
      .status(401)
      .json({ code: 'LOGIN' } as const);
  }
}

@ErrorHandler
export class Unavailable {
  /** @throws {TypeError} */
  onError() {
    return response()
      .status(503)
      .json({ code: 'UNAVAILABLE' } as const);
  }
}

@Middleware
export class Opaque {
  use() {
    return Response.json({ error: true });
  }
}

@Controller('/policies')
export class PoliciesController {
  /** @throws {TypeError} */
  @Get('/private')
  item() {
    return response()
      .status(401)
      .json({ code: 'EXPIRED' } as const);
  }

  @SkipMiddleware(Session)
  @Get('/public')
  list() {
    return { ok: true };
  }
}
