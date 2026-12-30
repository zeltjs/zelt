import { Controller, Get, createApp, http } from '@zeltjs/core';
import { enableAsyncContext } from '@zeltjs/core/async-context';

enableAsyncContext();

@Controller('/smoke')
export class SmokeController {
  @Get('/')
  greet() {
    return { message: 'Hello from Zelt' };
  }
}

export const app = createApp([http({ controllers: [SmokeController] })]);
