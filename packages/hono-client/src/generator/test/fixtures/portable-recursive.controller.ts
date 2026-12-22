import { Controller, Get } from '@zeltjs/core';

export type RecursiveNode = {
  id: string;
  children: RecursiveNode[];
};

@Controller('/portable-recursive')
export class PortableRecursiveController {
  @Get('/')
  tree(): RecursiveNode {
    return { id: 'root', children: [] };
  }
}
