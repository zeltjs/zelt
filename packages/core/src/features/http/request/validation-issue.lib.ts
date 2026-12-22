import type { StandardSchemaV1 } from '@standard-schema/spec';

import type { ValidationIssue } from '../error/error.types';

type IssueDetail = (issue: StandardSchemaV1.Issue) => Readonly<Record<string, unknown>>;

const isJsonPrimitive = (value: unknown): boolean =>
  value === null ||
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  Number.isFinite(value);

const isJsonRequirement = (value: unknown): boolean =>
  isJsonPrimitive(value) || (Array.isArray(value) && value.every(isJsonPrimitive));

// Only the fields describing the rule are sent; Valibot issues also carry the received input.
const valibotDetail: IssueDetail = (issue) => {
  const requirement: unknown = Reflect.get(issue, 'requirement');
  return {
    kind: Reflect.get(issue, 'kind'),
    type: Reflect.get(issue, 'type'),
    expected: Reflect.get(issue, 'expected'),
    ...(isJsonRequirement(requirement) && { requirement }),
  };
};

const issueDetails: ReadonlyMap<string, IssueDetail> = new Map([['valibot', valibotDetail]]);

const toPathKey = (segment: PropertyKey | StandardSchemaV1.PathSegment): string | number => {
  const key: unknown = typeof segment === 'object' ? segment.key : segment;
  return typeof key === 'number' && Number.isFinite(key) ? key : String(key);
};

export const toValidationIssue = (
  issue: StandardSchemaV1.Issue,
  vendor: string | undefined,
): ValidationIssue => {
  const detail = vendor === undefined ? undefined : issueDetails.get(vendor);
  return {
    ...detail?.(issue),
    message: issue.message,
    path: (issue.path ?? []).map(toPathKey),
  };
};
