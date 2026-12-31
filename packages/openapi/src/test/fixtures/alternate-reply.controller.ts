import { Controller, Get, response } from '@zeltjs/core';

@Controller('/reply')
export class ReplyController {
  /** @throws {TypeError} */
  @Get('/:id')
  show() {
    return response().status(201).json({ created: true });
  }
}
