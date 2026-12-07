import type { CachedProgram, OpaqueTypeReader } from '@zeltjs/decorator-metadata/inspect';
import { toGraphqlTypeName } from './graphql-name.lib';
import { readGraphqlScalarMarker } from './graphql-scalar-marker.lib';

type TSType = import('typescript').Type;

/**
 * Records that the scalar of `name` is published at `path`, with the value type that `variant`
 * numbers among the value types read for the name.
 * @throws {Error} when the endpoint does not register a scalar of that name
 */
export type PublishGraphqlScalar = (name: string, variant: number, path: string) => void;

export type GraphqlScalarUses = {
  /**
   * The claim on a type that is marked as a scalar, for type metadata to keep the type opaque.
   * The tag of a scalar is its name, and the variant numbers the value type the marker states.
   * Type metadata reads every type a resolver writes, published or not, so a marker that cannot
   * be read is recorded as a problem and never thrown here.
   */
  readonly readOpaque: OpaqueTypeReader;
  readonly publish: PublishGraphqlScalar;
  /**
   * To be called once every type of the schema is published: the check is over all of them.
   * @throws {Error} when the published types mark values of different types with one name
   */
  readonly assertOneValueTypePerName: () => void;
};

const isInterchangeable = (a: TSType, b: TSType, { checker }: CachedProgram): boolean =>
  checker.isTypeAssignableTo(a, b) && checker.isTypeAssignableTo(b, a);

// Two names that become one GraphQL name are still two scalars, each with its own codec.
/** @throws {Error} */
const assertRegistered = (
  name: string,
  path: string,
  registered: ReadonlyMap<string, string>,
): void => {
  const graphqlName = toGraphqlTypeName(name);
  const owner = registered.get(graphqlName);
  if (owner === name) return;
  const registration =
    owner === undefined
      ? 'the endpoint registers no scalar of that name. Add the scalar to the endpoint: graphql({ scalars: [...] }).'
      : `the endpoint registers the scalar ${owner}, a different scalar whose GraphQL name is ${graphqlName} as well. Register ${name} instead, or mark the value as ${owner}.`;
  throw new Error(
    `GraphQL scalar ${name} at ${path} is not registered: the type is marked as the scalar ${name}, and ${registration}`,
  );
};

/**
 * The scalars the types of one generation use. A scalar is its name: a marked type states the
 * name, and the codec is the one the endpoint registers under it. The value type a marker states
 * only tells whether two different scalars were given one name, and only where the schema
 * publishes the type: a type that is merely written, such as that of an unused parameter, takes
 * no part. Assignability is not transitive, so that is decided over all the published value
 * types of a name at once and never by comparing a new one to those met before it.
 */
export const createGraphqlScalarUses = (
  program: CachedProgram,
  /** The name of each registered scalar, by the GraphQL name it becomes. */
  registered: ReadonlyMap<string, string>,
): GraphqlScalarUses => {
  /** Every value type read for a name. The variant of a claim is the index of its value type. */
  const read = new Map<string, readonly TSType[]>();
  const published = new Map<string, Set<TSType>>();
  return {
    readOpaque: (type) => {
      const marker = readGraphqlScalarMarker(type, program);
      if (!marker) return undefined;
      if (marker.kind === 'broken') return { problem: marker.problem };
      if (marker.kind === 'id') return { tag: 'ID', variant: 0 };
      const known = read.get(marker.name) ?? [];
      const variant = known.indexOf(marker.value);
      if (variant >= 0) return { tag: marker.name, variant };
      read.set(marker.name, [...known, marker.value]);
      return { tag: marker.name, variant: known.length };
    },
    publish: (name, variant, path) => {
      assertRegistered(name, path, registered);
      const value = read.get(name)?.[variant];
      if (!value) {
        throw new Error(
          `GraphQL scalar ${name} at ${path} has no value type: its type was not read by this generation`,
        );
      }
      const values = published.get(name) ?? new Set<TSType>();
      published.set(name, values.add(value));
    },
    assertOneValueTypePerName: () => {
      const names = [...published.keys()].toSorted();
      for (const name of names) {
        const values = [...(published.get(name) ?? [])];
        const isOneValueType = values.every((a) =>
          values.every((b) => isInterchangeable(a, b, program)),
        );
        if (isOneValueType) continue;
        // The checker orders the types by when it met each one, so the message lists their
        // spellings sorted and without the place that happened to be converted first.
        const labels = [...new Set(values.map((value) => program.checker.typeToString(value)))];
        throw new Error(
          `GraphQL scalar name conflict: values of the types ${labels.toSorted().join(', ')} are marked as the scalar ${name}, and they are not one value type. A schema holds one scalar of a name, serialized by the one codec the endpoint registers for it: mark the values with one scalar, or rename one of the scalars.`,
        );
      }
    },
  };
};
