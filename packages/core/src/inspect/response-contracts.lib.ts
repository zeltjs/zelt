import type { TypeInfo } from '@zeltjs/decorator-metadata/inspect';
import type { HttpReplyFormat } from '../features/http/response/http-reply.types';

const HTTP_REPLY_FORMATS: ReadonlyMap<string, HttpReplyFormat> = new Map<string, HttpReplyFormat>([
  ['json', 'json'],
  ['text', 'text'],
  ['body', 'body'],
  ['redirect', 'redirect'],
  ['empty', 'empty'],
  ['stream', 'stream'],
  ['streamText', 'streamText'],
  ['sse', 'sse'],
]);

export const parseHttpReplyFormat = (value: string): HttpReplyFormat | undefined =>
  HTTP_REPLY_FORMATS.get(value);

export type TypedResponseInfo = {
  readonly body: TypeInfo;
  readonly status: number;
  readonly format: HttpReplyFormat;
};

export type ResponseSource = {
  readonly source: string;
  readonly responses: readonly (TypedResponseInfo | null)[];
};

export type UnknownResponseSummary = {
  readonly opaqueSources: readonly string[];
  readonly unknownBodies: readonly { readonly source: string; readonly status: number }[];
  readonly knownStatuses: readonly number[];
  readonly allSources: readonly string[];
};

export const summarizeUnknownResponses = (
  sources: readonly ResponseSource[],
): UnknownResponseSummary => {
  const opaque = new Set<string>();
  const unknownBodies: { readonly source: string; readonly status: number }[] = [];
  const unknownBodyKeys = new Set<string>();
  const known = new Set<number>();
  const all = new Set<string>();

  for (const { source, responses } of sources) {
    for (const reply of responses) {
      if (!reply) {
        opaque.add(source);
        all.add(source);
        continue;
      }
      known.add(reply.status);
      if (reply.format === 'json' && reply.body.kind === 'unknown') {
        all.add(source);
        const key = `${source}:${reply.status}`;
        if (!unknownBodyKeys.has(key)) {
          unknownBodyKeys.add(key);
          unknownBodies.push({ source, status: reply.status });
        }
      }
    }
  }

  return {
    opaqueSources: [...opaque],
    unknownBodies,
    knownStatuses: [...known].sort((a, b) => a - b),
    allSources: [...all],
  };
};

const property = (type: Extract<TypeInfo, { kind: 'object' }>, key: string) =>
  type.properties.find((p) => p.name === key)?.type;

const statuses = (status: TypeInfo | undefined): number[] => {
  if (status?.kind === 'union') return status.types.flatMap(statuses);
  return status?.kind === 'literal' && typeof status.value === 'number' ? [status.value] : [];
};

const literalFormat = (format: TypeInfo | undefined): HttpReplyFormat | undefined =>
  format?.kind === 'literal' && typeof format.value === 'string'
    ? parseHttpReplyFormat(format.value)
    : undefined;

const reply = (
  type: Extract<TypeInfo, { kind: 'object' }>,
  keys: readonly [string, string, string],
): (TypedResponseInfo | null)[] => {
  const body = property(type, keys[0]);
  const format = literalFormat(property(type, keys[1]));
  const codes = statuses(property(type, keys[2]));
  if (!body || !format || !codes.length) return [null];
  return codes.map((status) => ({ body, status, format }));
};

export const hasReplyBrand = (properties: readonly { readonly name: string }[]) =>
  properties.some((p) => p.name.startsWith('__@HTTP_REPLY_BRAND@'));

const objectResponse = (type: Extract<TypeInfo, { kind: 'object' }>) => {
  if (hasReplyBrand(type.properties)) return reply(type, ['body', 'format', 'status']);
  if (property(type, '_status') && property(type, '_format') && property(type, '_data'))
    return reply(type, ['_data', '_format', '_status']);
  return undefined;
};

export const responseContracts = (type: TypeInfo, source: string): (TypedResponseInfo | null)[] => {
  if (type.kind === 'promise') return responseContracts(type.inner, source);
  if (type.kind === 'union')
    return type.types.flatMap((branch) => responseContracts(branch, source));
  if (type.kind === 'unknown') return [null];
  const typed = type.kind === 'object' ? objectResponse(type) : undefined;
  return (
    typed ?? (source === 'controller' ? [{ body: type, status: 200, format: 'json' }] : [null])
  );
};
