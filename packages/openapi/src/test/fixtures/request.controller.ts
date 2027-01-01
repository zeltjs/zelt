import { Controller, Post, request } from '@zeltjs/core';

import { RequestSchema } from './schemas';

const options = { target: 'form' } as const;

@Controller('/body')
export class RequestController {
  @Post('/form')
  form(req = request(RequestSchema, options)) {
    return req.method();
  }

  @Post('/json')
  json(req = request(RequestSchema, { ...options, target: 'json' })) {
    return req.method();
  }
}

const dynamicOptions = (): { target?: 'form' } => ({});

@Controller('/dynamic')
export class DynamicController {
  @Post('/')
  create(req = request(RequestSchema, dynamicOptions())) {
    return req.method();
  }
}

const PrivateBody = RequestSchema;

@Controller('/private')
export class PrivateSchemaController {
  @Post('/')
  create(req = request(PrivateBody)) {
    return req.method();
  }
}
