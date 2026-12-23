import { Controller, Post, request } from '@zeltjs/core';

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

  @Post('/json')
  json(req = request(Body, { ...options, target: 'json' })) {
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
