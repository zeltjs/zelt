import { Controller, Post, request } from '@zeltjs/core';

type CreateUserInput = { name: string };

const createUserSchema = {
  '~standard': {
    version: 1,
    vendor: 'portable-test',
    validate: (value: unknown) => ({ value: value as CreateUserInput }),
    types: undefined as unknown as { input: CreateUserInput; output: CreateUserInput },
  },
} as const;

@Controller('/portable-validated')
export class PortableValidatedController {
  @Post('/')
  create(req = request(createUserSchema)) {
    void req;
    return { ok: true };
  }
}
