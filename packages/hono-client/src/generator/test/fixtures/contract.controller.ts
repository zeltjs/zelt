import {
  Controller,
  ErrorHandler,
  Get,
  Middleware,
  response,
  SkipMiddleware,
  UseMiddleware,
} from '@zeltjs/core';

@Middleware
export class RequireSession {
  /** @throws {TypeError} */
  use() {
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
export class RawMiddleware {
  use() {
    return Response.json({});
  }
}

@Controller('/contract')
export class ContractController {
  @Get('/opaque')
  @UseMiddleware(RawMiddleware)
  opaque() {
    return { id: 1 };
  }

  @Get('/private')
  authenticated() {
    return { id: 1 };
  }

  @Get('/public')
  @SkipMiddleware(RequireSession)
  publicRoute() {
    return { id: 1 };
  }
}
