import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GraphqlResolverClass, ModelRef } from '../../index';
import {
  IsTypeOf as Check,
  createGraphqlExecutor,
  Mutation,
  Query,
  Relation,
  ResolveField,
  ResolveMultiField,
  Resolver,
} from '../../index';
import { parseGraphqlPrebuiltEntry } from '../../runtime/prebuilt/main';
import { tsconfig } from '../fixtures/tsconfig';

const generate = (...resolvers: GraphqlResolverClass[]) =>
  generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
class Person {
  constructor(readonly id: string) {}
}
class Product {
  constructor(readonly id: string) {}
}
type Hit = Person | Product;
type Item = Product;
class Base {
  @Check<Person>()
  matchesPerson(value: unknown): boolean {
    return value instanceof Person;
  }
}
@Resolver()
class Checks extends Base {
  @Check<Item>()
  async matchesProduct(value: unknown): Promise<boolean> {
    return value instanceof Product;
  }
}
@Resolver()
class Search {
  @Query()
  async search(): Promise<Hit[]> {
    return [new Product('p'), new Person('u')];
  }
}
it('dispatches identical object shapes using inherited and async checks through a prebuilt', async () => {
  const resolvers = [Search, Checks];
  const generated = await generate(...resolvers);
  const entry = parseGraphqlPrebuiltEntry(
    JSON.parse(JSON.stringify({ runtime: generated, resolversHash: 'test' })),
  );
  if (!entry) throw new Error('missing prebuilt');
  const execute = createGraphqlExecutor({
    runtime: entry.runtime,
    resolvers,
    resolveResolver: (r) => new r(),
  });
  expect(
    await execute({ query: '{search{__typename ...on Person{id} ...on Product{id}}}' }),
  ).toEqual({
    data: {
      search: [
        { __typename: 'Product', id: 'p' },
        { __typename: 'Person', id: 'u' },
      ],
    },
  });
});
@Resolver()
class MoreChecks {
  @Check<Person>()
  again(value: unknown): boolean {
    return value instanceof Person;
  }
}
it('rejects missing or duplicate type checks', async () => {
  await expect(generate(Search)).rejects.toThrow(/needs __typename or @IsTypeOf/);
  await expect(generate(Search, Checks, MoreChecks)).rejects.toThrow(
    /Duplicate @IsTypeOf for Person/,
  );
});

type Left = { __typename: 'Left'; a: string; note?: string };
type Right = { __typename: 'Right'; b: string };
type Choice = Left | Right;
type Status = 'open' | 'closed' | null;
type Row = { id: string; choice: Choice; status: Status };
@Resolver()
class Rows {
  @Query() row(): ModelRef<Row> {
    return { id: 'r' };
  }
  @ResolveMultiField() values(_row: Pick<Row, 'id'>): Pick<Row, 'choice' | 'status'> {
    return { choice: { __typename: 'Left', a: 'ok' }, status: 'open' };
  }
}
it('uses explicit tags with omitted optional fields and retains nullable enum aliases', async () => {
  const runtime = await generate(Rows);
  expect(runtime.schemaSdl).toContain('status: Status\n');
  expect(runtime.schemaSdl).not.toContain('__typename');
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Rows],
    resolveResolver: () => new Rows(),
  });
  expect(await execute({ query: '{row{status choice{__typename ...on Left{a note}}}}' })).toEqual({
    data: { row: { status: 'OPEN', choice: { __typename: 'Left', a: 'ok', note: null } } },
  });
});

type Left_Thing = { a: string };
type LeftThing = { b: string };
type Collision = Left_Thing | LeftThing;
@Resolver()
class Clash {
  @Query() clash(): Collision {
    return { a: 'ok' };
  }
}
type Refs = ModelRef<Person> | ModelRef<Product>;
@Resolver()
class RefSearch {
  @Query() refs(): Refs[] {
    return [];
  }
}
type Broken = { id: string; text: Promise<string> };
@Resolver()
class BrokenModel {
  @ResolveMultiField() load(_r: Pick<Broken, 'id'>): Pick<Broken, 'text'> {
    return { text: Promise.resolve('x') };
  }
}
@Resolver()
class BrokenList {
  @Query() texts(): Promise<string>[] {
    return [];
  }
}
@Resolver()
class OverloadedMutation {
  change(): string;
  change(flag: true): number;
  @Mutation() change(flag?: true): string | number {
    return flag ? 1 : 'a';
  }
}
@Resolver()
class OverloadedField {
  label(parent: Person): string;
  @ResolveField() label(parent: Person): string {
    return parent.id;
  }
}
@Resolver()
class OverloadedProvider {
  load(parent: Pick<Row, 'id'>): Pick<Row, 'status'>;
  @ResolveMultiField() load(_parent: Pick<Row, 'id'>): Pick<Row, 'status'> {
    return { status: null };
  }
}
@Resolver()
class OverloadedRelation {
  next(parent: Pick<Row, 'id'>): ModelRef<Row>;
  @Relation() next(parent: Pick<Row, 'id'>): ModelRef<Row> {
    return parent;
  }
}
it.each([
  [Clash, 'two members named LeftThing'],
  [RefSearch, 'unions containing ModelRef'],
  [BrokenModel, 'Promise is only allowed'],
  [BrokenList, 'Promise is only allowed'],
  [OverloadedMutation, 'overloaded @Mutation'],
  [OverloadedField, 'overloaded @ResolveField'],
  [OverloadedProvider, 'overloaded @ResolveMultiField'],
  [OverloadedRelation, 'overloaded @Relation'],
] as const)('rejects %s at generation', async (resolver, reason) => {
  await expect(generate(resolver)).rejects.toThrow(reason);
});

@Resolver()
class BadInput {
  @Check<Person>()
  invalid(value: Person): boolean {
    return value instanceof Person;
  }
}
@Resolver()
class BadResult {
  @Check<Person>()
  invalid(value: unknown): string {
    return String(value);
  }
}
class GenericChecks<T extends object> {
  @Check<T>()
  invalid(value: unknown): boolean {
    return Boolean(value);
  }
}
@Resolver()
class Unresolved extends GenericChecks<Person> {}
@Resolver()
class OverloadedCheck {
  invalid(value: unknown): boolean;
  @Check<Person>()
  invalid(value: unknown): boolean {
    return value instanceof Person;
  }
}
type Incorrect = { __typename: 'Another'; id: string };
type BadUnion = Incorrect | Right;
@Resolver()
class BadTag {
  @Query() result(): BadUnion {
    return { __typename: 'Another', id: 'id' };
  }
}
it.each([
  [BadInput, 'one unknown parameter'],
  [BadResult, 'must return boolean'],
  [Unresolved, 'concrete named object type'],
  [OverloadedCheck, 'overloaded @IsTypeOf'],
  [BadTag, 'Incorrect.__typename'],
] as const)('rejects invalid discriminator %s', async (resolver, reason) => {
  await expect(generate(resolver)).rejects.toThrow(reason);
});

@Resolver()
class NoMatch {
  @Query()
  result(): Hit {
    return { id: 'not an instance' };
  }
}
it('does not fall back to a property match if no check succeeds', async () => {
  const resolvers = [Checks, NoMatch];
  const runtime = await generate(...resolvers);
  const execute = createGraphqlExecutor({ runtime, resolvers, resolveResolver: (r) => new r() });
  const result = await execute({ query: '{result{__typename}}' });
  expect(result.errors?.[0]?.path).toEqual(['result']);
  expect(result.data).toBeNull();
});
