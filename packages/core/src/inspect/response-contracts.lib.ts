import type { TypeInfo } from '@zeltjs/decorator-metadata/inspect';

export type TypedResponseInfo = {
  readonly body: TypeInfo;
  readonly status: number;
  readonly format: string;
};

const property = (type: Extract<TypeInfo, { kind: 'object' }>, key: string) =>
  type.properties.find((p) => p.name === key)?.type;

const statuses = (status: TypeInfo | undefined): number[] => {
  if (status?.kind === 'union') return status.types.flatMap(statuses);
  return status?.kind === 'literal' && typeof status.value === 'number' ? [status.value] : [];
};

const literalFormat = (format: TypeInfo | undefined) =>
  format?.kind === 'literal' && typeof format.value === 'string' ? format.value : undefined;

const reply = (
  type: Extract<TypeInfo, { kind: 'object' }>,
  keys: readonly [string, string, string],
) => {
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
