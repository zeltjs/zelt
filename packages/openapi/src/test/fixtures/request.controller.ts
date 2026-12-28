import { Controller, Post, request, response } from '@zeltjs/core';

export const Body = {
  '~standard': {
    version: 1 as const,
    vendor: 'test',
    validate: (value: unknown) => ({ value }),
  },
};

const options = { target: 'form' } as const;

@Controller('/body')
export class RequestController {
  @Post('/form')
  form(req = request(Body, options)) {
    return req.method();
  }

  /** @throws {TypeError} */
  @Post('/json')
  json(req = request(Body, { ...options, target: 'json' })) {
    if (req.method() === 'POST')
      return response()
        .status(400)
        .json({ code: 'CUSTOM' } as const);
    return req.method();
  }
}

const dynamicOptions = (): { target?: 'form' } => ({});

@Controller('/dynamic')
export class DynamicController {
  @Post('/')
  create(req = request(Body, dynamicOptions())) {
    return req.method();
  }
}

const PrivateBody = Body;

@Controller('/private')
export class PrivateSchemaController {
  @Post('/')
  create(req = request(PrivateBody)) {
    return req.method();
  }
}
