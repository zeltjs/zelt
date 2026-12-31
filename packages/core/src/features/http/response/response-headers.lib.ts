import { isWebResponse } from '@zeltjs/unsafe-type-lib';
import type { HttpExecutionResult } from './http-reply.types';

type Update = (headers: Headers) => void;
const updateResponse = (response: Response, update: Update): Response => {
  const headers = new Headers(response.headers);
  update(headers);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

export function withResponseHeaders(
  result: HttpExecutionResult,
  update: Update,
): HttpExecutionResult;
export function withResponseHeaders(result: Response, update: Update): Response;
export function withResponseHeaders(
  result: Response | HttpExecutionResult,
  update: Update,
): Response | HttpExecutionResult {
  if (isWebResponse(result)) return updateResponse(result, update);
  return { ...result, response: updateResponse(result.response, update) };
}
