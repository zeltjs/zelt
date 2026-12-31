export const withResponseHeaders = (
  response: Response,
  update: (headers: Headers) => void,
): Response => {
  const headers = new Headers(response.headers);
  update(headers);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};
