import type { MethodInfo, TypeInfo } from '@zeltjs/decorator-metadata/inspect';
import { match } from 'ts-pattern';
import type { JsonSchema } from './schema.types';
import { typeInfoToJsonSchema } from './type-to-schema.lib';

type SchemaMap = Record<string, JsonSchema>;
type Controller = { readonly name: string };
type Route = { readonly methodName: string; readonly authorizedRoles?: readonly string[] };
export type ResponseSource = { readonly name: string; readonly type: TypeInfo };
const isVoidType = (type: TypeInfo): boolean =>
  type.kind === 'primitive' && type.type === 'undefined';

const VALIDATION_ERROR_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    code: { const: 'VALIDATION_FAILED' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          message: { type: 'string' },
          path: { type: 'array', items: { type: ['string', 'number'] } },
        },
        required: ['message', 'path'],
      },
    },
  },
  required: ['code', 'issues'],
};

type TypedResponseInfo = {
  readonly body: TypeInfo;
  readonly status: number;
  readonly format: string;
};

const literalProperty = (type: TypeInfo, name: string): string | number | boolean | undefined => {
  if (type.kind !== 'object') return undefined;
  const property = type.properties.find((candidate) => candidate.name === name);
  return property?.type.kind === 'literal' ? property.type.value : undefined;
};

const responseProperties = (
  type: Extract<TypeInfo, { kind: 'object' }>,
  bodyKey: string,
  statusKey: string,
  formatKey: string,
): TypedResponseInfo | undefined => {
  const body = type.properties.find((property) => property.name === bodyKey)?.type;
  const status = literalProperty(type, statusKey);
  const format = literalProperty(type, formatKey);
  if (!body || typeof status !== 'number' || typeof format !== 'string') return undefined;
  return { body, status, format };
};

const typedResponseInfo = (type: TypeInfo): TypedResponseInfo | undefined => {
  if (type.kind !== 'object') return undefined;
  const branded = type.properties.some((property) =>
    property.name.startsWith('__@HTTP_REPLY_BRAND@'),
  );
  return branded
    ? responseProperties(type, 'body', 'status', 'format')
    : responseProperties(type, '_data', '_status', '_format');
};

const flattenResponseTypes = (type: TypeInfo): readonly TypeInfo[] => {
  if (type.kind === 'promise') return flattenResponseTypes(type.inner);
  if (type.kind === 'union') return type.types.flatMap(flattenResponseTypes);
  return [type];
};

const responseContentType = (format: string): string | undefined => {
  if (format === 'json') return 'application/json';
  if (format === 'text' || format === 'streamText') return 'text/plain';
  if (format === 'sse') return 'text/event-stream';
  return format === 'body' || format === 'stream' ? 'application/octet-stream' : undefined;
};

type ResponseSchema = JsonSchema & { readonly anyOf?: readonly JsonSchema[] };
type ResponseEntry = { description: string; content?: Record<string, { schema: ResponseSchema }> };
type Responses = Partial<Record<number, ResponseEntry>>;

const mergeSchema = (previous: ResponseSchema | undefined, schema: JsonSchema): ResponseSchema =>
  previous ? { anyOf: [...(previous.anyOf ?? [previous]), schema] } : schema;

const addResponse = (
  responses: Responses,
  status: number,
  format?: string,
  schema?: JsonSchema,
) => {
  responses[status] ??= { description: status >= 400 ? 'Error' : 'OK' };
  const entry = responses[status];
  if (!format || !schema) return;
  entry.content ??= {};
  entry.content[format] = { schema: mergeSchema(entry.content[format]?.schema, schema) };
};

const errorSchema = (code: string): JsonSchema => ({
  type: 'object',
  properties: { code: { const: code }, message: { type: 'string' } },
  required: ['code', 'message'],
});

export const addBuiltinResponses = (
  responses: Responses,
  schemas: SchemaMap,
  route: Route,
  validated: boolean,
) => {
  const error = (status: number, code: string) =>
    addResponse(
      responses,
      status,
      'application/json',
      registerSchema(schemas, `Zelt_${code}`, errorSchema(code)),
    );
  error(500, 'INTERNAL_ERROR');
  if (route.authorizedRoles) {
    error(401, 'UNAUTHORIZED');
    if (route.authorizedRoles.length) error(403, 'FORBIDDEN');
  }
  if (validated) {
    addResponse(
      responses,
      400,
      'application/json',
      registerSchema(schemas, 'ValidationErrorBody', VALIDATION_ERROR_SCHEMA),
    );
    error(400, 'BAD_REQUEST');
    error(415, 'UNSUPPORTED_MEDIA_TYPE');
  }
};

const incomplete = (type: TypeInfo): boolean =>
  match(type)
    .with({ kind: 'unknown' }, { kind: 'named' }, { kind: 'ref' }, () => true)
    .with({ kind: 'array' }, (t) => incomplete(t.items))
    .with({ kind: 'promise' }, (t) => incomplete(t.inner))
    .with({ kind: 'union' }, (t) => t.types.some(incomplete))
    .with({ kind: 'object' }, (t) =>
      t.properties.some((p) => !p.name.startsWith('__@') && incomplete(p.type)),
    )
    .with({ kind: 'literal' }, { kind: 'primitive' }, () => false)
    .exhaustive();

const registerSchema = (schemas: SchemaMap, base: string, schema: JsonSchema) => {
  let key = base;
  let suffix = 1;
  while (schemas[key] && JSON.stringify(schemas[key]) !== JSON.stringify(schema))
    key = `${base}_${suffix++}`;
  schemas[key] = schema;
  return { $ref: `#/components/schemas/${key}` };
};

const normalize = (type: TypeInfo, controller: boolean): TypedResponseInfo | undefined => {
  const typed = typedResponseInfo(type);
  if (typed) return typed;
  if (!controller || type.kind === 'unknown') return undefined;
  if (
    type.kind === 'object' &&
    type.properties.some((p) => p.name.startsWith('__@HTTP_REPLY_BRAND@'))
  )
    return undefined;
  return { body: type, status: 200, format: 'json' };
};

const publish = (
  responses: Responses,
  schemas: SchemaMap,
  key: string,
  reply: TypedResponseInfo,
): boolean => {
  const content = responseContentType(reply.format);
  if (!content) {
    addResponse(responses, reply.status);
    return reply.format === 'empty' || reply.format === 'redirect';
  }
  if (reply.format !== 'json' && reply.format !== 'text') {
    addResponse(responses, reply.status, content, { type: 'string' });
    return true;
  }
  if (incomplete(reply.body)) {
    addResponse(responses, reply.status);
    return false;
  }
  const { schema } = typeInfoToJsonSchema(reply.body);
  if (!Object.keys(schema).length) return false;
  addResponse(responses, reply.status, content, registerSchema(schemas, key, schema));
  return true;
};

export const buildResponses = (
  controller: Controller,
  route: Route,
  method: MethodInfo | undefined,
  schemas: SchemaMap,
  sources: readonly ResponseSource[],
) => {
  const responses: Responses = {};
  const unknown = new Set<string>();
  const base = `${controller.name}_${route.methodName}_Response`;
  const collect = (source: ResponseSource, suffix: string, isController: boolean) => {
    const types = flattenResponseTypes(source.type);
    for (const [index, type] of types.entries()) {
      if (isVoidType(type)) {
        if (isController) addResponse(responses, 200);
        continue;
      }
      const reply = normalize(type, isController);
      if (!reply) {
        unknown.add(source.name);
        continue;
      }
      const key = base + suffix + (types.length > 1 ? `_${reply.status}_${index}` : '');
      if (!publish(responses, schemas, key, reply)) unknown.add(source.name);
    }
  };
  collect(
    {
      name: `${controller.name}.${route.methodName}`,
      type: method?.returnType ?? { kind: 'unknown' },
    },
    '',
    true,
  );
  for (const [i, source] of sources.entries()) collect(source, `_handler_${i}`, false);

  return { responses, unknown: [...unknown] };
};
