// GraphQL needs the concrete member of every union value, while resolvers return
// plain objects. How a union tells its members apart is decided once, when the
// schema is generated, so a union the runtime could not resolve fails the build.
export type GraphqlUnionResolution =
  | {
      by: 'discriminator';
      readonly field: string;
      /** Discriminator value -> member type name. */
      readonly members: Readonly<Record<string, string>>;
    }
  | {
      by: 'fields';
      /** Member type name -> fields every value of that member has. */
      readonly members: Readonly<Record<string, readonly string[]>>;
    };

export type GraphqlUnionMemberShape = {
  readonly name: string;
  readonly fields: readonly {
    readonly name: string;
    readonly optional: boolean;
    readonly stringLiteral: string | undefined;
  }[];
};

const findDiscriminator = (
  members: readonly GraphqlUnionMemberShape[],
): GraphqlUnionResolution | undefined => {
  const [first] = members;
  if (!first) return undefined;
  for (const candidate of first.fields) {
    const entries = members.flatMap((member) => {
      const field = member.fields.find((f) => f.name === candidate.name);
      const value = field && !field.optional ? field.stringLiteral : undefined;
      return value === undefined ? [] : [[value, member.name] as const];
    });
    const values = new Set(entries.map(([value]) => value));
    if (entries.length !== members.length || values.size !== entries.length) continue;
    return { by: 'discriminator', field: candidate.name, members: Object.fromEntries(entries) };
  }
  return undefined;
};

const requiredFields = (member: GraphqlUnionMemberShape): readonly string[] =>
  member.fields.filter((field) => !field.optional).map((field) => field.name);

/** @throws {Error} */
const resolveByFields = (
  unionName: string,
  members: readonly GraphqlUnionMemberShape[],
): GraphqlUnionResolution => {
  for (const member of members) {
    const required = requiredFields(member);
    for (const other of members) {
      if (other === member) continue;
      const otherFields = new Set(other.fields.map((field) => field.name));
      // A value of `other` may carry every field `member` requires, so both would match it.
      if (required.every((field) => otherFields.has(field))) {
        throw new Error(
          `GraphQL union ${unionName} cannot tell ${member.name} from ${other.name} at runtime: give every member a field with a distinct string literal, such as type: '${member.name}'`,
        );
      }
    }
  }
  return {
    by: 'fields',
    members: Object.fromEntries(members.map((member) => [member.name, requiredFields(member)])),
  };
};

/** @throws {Error} */
export const decideGraphqlUnionResolution = (
  unionName: string,
  members: readonly GraphqlUnionMemberShape[],
): GraphqlUnionResolution => findDiscriminator(members) ?? resolveByFields(unionName, members);

/** @throws {Error} */
export const resolveGraphqlUnionMember = (
  unionName: string,
  resolution: GraphqlUnionResolution,
  value: object,
): string => {
  if (resolution.by === 'discriminator') {
    const discriminator: unknown = Reflect.get(value, resolution.field);
    const member = new Map(Object.entries(resolution.members)).get(String(discriminator));
    if (typeof discriminator !== 'string' || member === undefined) {
      throw new Error(
        `GraphQL union ${unionName} has no member for ${resolution.field}: ${String(discriminator)}`,
      );
    }
    return member;
  }
  const keys = new Set(Object.keys(value));
  const matches = Object.entries(resolution.members).filter(([, fields]) =>
    fields.every((field) => keys.has(field)),
  );
  const [match] = matches;
  if (!match || matches.length !== 1) {
    throw new Error(
      `GraphQL union ${unionName} could not resolve exactly one member for value fields: ${[...keys].join(', ')}`,
    );
  }
  return match[0];
};

const toRecord = (value: unknown): object | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined;

// Object.fromEntries keeps a '__proto__' key as data; assigning it would set the prototype.
const parseStringRecord = (value: unknown): Record<string, string> | undefined => {
  const record = toRecord(value);
  if (!record) return undefined;
  const entries = Object.entries(record);
  const strings = entries.flatMap(([key, entry]) =>
    typeof entry === 'string' ? [[key, entry] as const] : [],
  );
  return strings.length === entries.length ? Object.fromEntries(strings) : undefined;
};

const parseStringArrayRecord = (value: unknown): Record<string, string[]> | undefined => {
  const record = toRecord(value);
  if (!record) return undefined;
  const entries = Object.entries(record);
  const arrays = entries.flatMap(([key, entry]) => {
    if (!Array.isArray(entry)) return [];
    const strings = entry.filter((item) => typeof item === 'string');
    return strings.length === entry.length ? [[key, strings] as const] : [];
  });
  return arrays.length === entries.length ? Object.fromEntries(arrays) : undefined;
};

export const parseGraphqlUnionResolution = (value: unknown): GraphqlUnionResolution | undefined => {
  const record = toRecord(value);
  if (!record) return undefined;
  const by: unknown = Reflect.get(record, 'by');
  if (by === 'discriminator') {
    const field: unknown = Reflect.get(record, 'field');
    const members = parseStringRecord(Reflect.get(record, 'members'));
    return typeof field === 'string' && members ? { by, field, members } : undefined;
  }
  if (by === 'fields') {
    const members = parseStringArrayRecord(Reflect.get(record, 'members'));
    return members ? { by, members } : undefined;
  }
  return undefined;
};
