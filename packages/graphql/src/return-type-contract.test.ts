import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { executeGraphqlRequest } from './graphql-runtime.lib';
import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
import type { GqlOutput } from './index';
import { Mutation, Query, ResolveField, Resolver } from './index';
import type { Shipping } from './test/fixtures/return-type-barrel-import.types';
import { DeclaredPromise } from './test/fixtures/return-type-declared-promise';
import type {
  Level as OtherLevel,
  Page as OtherPage,
  User as OtherUser,
  Priced,
} from './test/fixtures/return-type-other-module.types';
import type { CentsScalar, OtherCentsScalar } from './test/fixtures/return-type-scalar';

type Success<T> = { type: 'Success'; readonly value: T };
type Failure<E> = { type: 'Failure'; readonly error: E };
type Result<T, E> = Success<T> | Failure<E>;
type ResultAsync<T, E> = Promise<Result<T, E>>;

type User = { readonly id: string; readonly name: string };
type Post = { readonly id: string; readonly title: string };
type AppError = { readonly message: string };
type UserPayload = Result<User, AppError>;
type UserPayloadAlias = UserPayload;

type Cat = { readonly meow: string };
type Dog = { readonly bark: string };
type Pet = Cat | Dog;
type PetHolder = { readonly pet?: Pet };
type MaybePet = Cat | Dog | null;

type Page<T> = { readonly items: readonly T[]; readonly total: number };
type Wrapper = { readonly result: Result<User, AppError> };
type Owner = {
  readonly user: User;
  readonly posts: readonly Post[];
  readonly inline: { readonly a: string };
  readonly maybe: User | null;
  readonly pet: Pet;
};

interface IUser {
  readonly id: string;
}
type HasInterface = { readonly i: IUser };
interface IBox<T> {
  readonly boxed: T;
}
class CBox<T> {
  constructor(readonly boxed: T) {}
}

type Item<K, P> = { readonly kind: K; readonly payload: P };
type Paid = { readonly amount: number };
type Note = { readonly text: string };
type Entry = Item<'paid', Paid> | Item<'note', Note>;

type A = { readonly a: string };
type BC = { readonly bc: string };
type AB = { readonly ab: string };
type C = { readonly c: string };
type Pair<L, R> = { readonly left: L; readonly right: R };

type Leaf = { readonly leaf: string };
type Branch = { readonly children: readonly Tree[] };
type Tree = Leaf | Branch;

const brand: unique symbol = Symbol('brand');
type Branded = { [brand]: 'Branded'; readonly id: string };

type State = 'active' | 'disabled';
type MaybeState = 'active' | 'disabled' | null;

type CentsAlias = GqlOutput<typeof CentsScalar>;
type Invoice = { readonly total: CentsAlias; readonly lines?: readonly CentsAlias[] };

type MaybeCents = CentsAlias | null;
type Refund = { readonly amount: MaybeCents };
type Flagged = { readonly flag: boolean | null };
type CartItems = { readonly sku: string };
type Cart = { readonly items: readonly CartItems[] };

type Order = { readonly itemDetails: { readonly sku: string } };
type OrderItem = { readonly details: { readonly qty: number } };
type Basket = { readonly order: Order; readonly item: OrderItem };

type Summary = { readonly id: string };
type Detail = { readonly id: string; readonly body: string };
type Doc = Summary | Detail;
type ByEmail = { readonly id: string; readonly email?: string };
type ByPhone = { readonly id: string; readonly phone?: string };
type Contact = ByEmail | ByPhone;
type Circle = { readonly radius: number; readonly label?: string };
type Square = { readonly side: number };
type Shape = Circle | Square;

type Rival = { readonly fee: GqlOutput<typeof OtherCentsScalar> };
type Box<T> = { readonly value: T };

enum Level {
  Low = 'low',
  High = 'high',
}
type Leveled = { readonly level: Level };
type MaybeActive = State | null;
type UserPage = Page<User>;
type Later<T> = Promise<T>;

type Alpha = { readonly alpha: string };
type Beta = { readonly beta: string };
type Gamma = { readonly gamma: string };
type Choice<T> = (null extends T ? Alpha : Beta) | Gamma;
type Mutability<T> = (T extends unknown[] ? Alpha : Beta) | Gamma;
type Nullability<T> = { readonly picked: null extends T ? Alpha : Beta };

const toFlags = <T extends object>(value: T) => {
  type Flags = { readonly [K in keyof T]: boolean };
  const flags = Object.fromEntries(Object.keys(value).map((key) => [key, true])) as Flags;
  return flags;
};
const wrapValue = <T>(value: T) => {
  type Wrapped = { readonly value: T };
  const wrapped: Wrapped = { value };
  return wrapped;
};

type Category = { readonly name: string; readonly children: readonly Category[] };
type TreeNode<T> = { readonly value: T; readonly children: readonly TreeNode<T>[] };
type Author = { readonly name: string; readonly articles: readonly Article[] };
type Article = { readonly title: string; readonly author: Author | null };
type Address = { readonly city: { readonly name: string } };
type Vendor = { readonly address: Address };
type Product = { readonly vendor: Vendor };
type Line = { readonly product: Product };
type Purchase = { readonly lines: readonly Line[] };
type Low = { readonly value: string };
type Mid = { readonly first: Low; readonly second: Low };
type Top = { readonly left: Mid; readonly right: Mid };
type Deep<T> = { readonly next: Deep<T[]> | null };

type Stringify<T> = { readonly [K in keyof T]: string };
type Labels = Stringify<Invoice> & { readonly extra: string };
interface LabelsInterface extends Stringify<Invoice> {
  readonly extra: string;
}
type Ledger = {
  readonly entries: readonly (CentsAlias | null)[];
  readonly generic: ReadonlyArray<CentsAlias | null>;
  // biome-ignore format: the parentheses are the input under test
  readonly paren: (CentsAlias);
};
class Receipt {
  constructor(readonly label: string) {}

  get total(): GqlOutput<typeof CentsScalar> {
    return { cents: 500 };
  }
}
class Tab {
  readonly closed: CentsAlias = { cents: 2 };

  constructor(readonly opened: CentsAlias) {}
}
interface Bill {
  readonly amount: CentsAlias;
}
interface Bill {
  readonly amount: CentsAlias;
  readonly note: string;
}

interface NotedBill extends Bill {
  readonly memo: string;
}
type KeptScalars = {
  readonly required: Required<Invoice>;
  readonly picked: Pick<Priced, 'amount'>;
  readonly omitted: Omit<Priced, 'label'>;
  readonly intersected: Invoice & { readonly at: string };
  readonly extended: NotedBill;
};

type Disc = { readonly radius: number; readonly side?: number };
type Tile = { readonly side: number };
type Figure = Disc | Tile;
class Kitten {
  constructor(readonly name: string) {}

  get meow(): string {
    return `${this.name} meows`;
  }
}
class Puppy {
  constructor(readonly name: string) {}

  get bark(): string {
    return `${this.name} barks`;
  }
}
type Litter = Kitten | Puppy;
class Sparrow {
  constructor(readonly wingspan: number) {}

  get song(): string {
    return 'chirp';
  }
}
class Trout {
  constructor(readonly fins: number) {}

  get splash(): string {
    return 'splash';
  }
}
type Sighting = Sparrow | Trout;
type Singer = { readonly song: string };
type Chorus = Sparrow | Singer;

type Stock = 'in-stock' | 'absent';
type EnumPage<T> = { readonly items: readonly T[] };
type Casing = 'foo' | 'Foo';
type Cased = { readonly value: Casing };

type Reserved = { readonly __typename: string; readonly id: string };
const stamp: unique symbol = Symbol('stamp');
type OnlyBrand = { [stamp]: true };

type Users = readonly User[];
type NullablePet = Pet | null;
type OptionalNullablePet = NullablePet | undefined;

type Account = { readonly id: string; readonly email: string; readonly plan: string };
type PickHolder = { readonly picked: Pick<Account, 'email' | 'plan'> };
type OmitHolder = { readonly rest: Omit<Account, 'email' | 'plan'> };
type AccountContact = Pick<Account, 'email' | 'plan'>;
type ContactHolder = { readonly contact: AccountContact };

const ada: User = { id: '1', name: 'Ada' };
const post: Post = { id: '1', title: 'Hello' };
const success: Success<User> = { type: 'Success', value: ada };
const failure: Failure<AppError> = { type: 'Failure', error: { message: 'boom' } };
const cat: Cat = { meow: 'meow' };
const loadUser = (): Result<User, AppError> => success;

type MaybePetHolder = { readonly pet?: MaybePet };

const linkOf = <T>(value: T) => {
  type Chain = { readonly knot: Knot };
  type Knot = { readonly chain: Chain | null; readonly value: T };
  const knot: Knot = { chain: null, value };
  const chain: Chain = { knot };
  return { chain, knot };
};
const postLinks = linkOf(post);

type Leveling<T> = (T extends Level ? Alpha : Beta) | Gamma;

const keepOf = <T extends object>(value: T) => {
  type Kept = { readonly [K in keyof T]: T[K] };
  const kept: Kept = value;
  return kept;
};
type Sparse = { readonly note?: string | undefined };
type Dense = { readonly note: string | undefined };

type Matrix = Matrix[];
type Cover = { readonly title: string; [stamp]: Deep<string> };
type Sheet = { readonly cover: Cover; readonly owner: User };

type Subscription = { readonly id: string };
type Plan = Subscription;
interface ExtendedPlan extends Subscription {}
type Grid = { readonly cells: Matrix; readonly owner: User };

@Resolver()
class DirectResult {
  @Query()
  f(): Result<User, AppError> {
    return success;
  }
}

@Resolver()
class PromisedResult {
  @Query()
  f(): Promise<Result<User, AppError>> {
    return Promise.resolve(success);
  }
}

@Resolver()
class PromiseAliasResult {
  @Query()
  f(): ResultAsync<User, AppError> {
    return Promise.resolve(success);
  }
}

@Resolver()
class RenamedResult {
  @Query()
  f(): UserPayload {
    return success;
  }
}

@Resolver()
class TwiceRenamedResult {
  @Query()
  f(): UserPayloadAlias {
    return success;
  }
}

@Resolver()
class PromisedUnion {
  @Query()
  f(): Promise<Pet> {
    return Promise.resolve(cat);
  }
}

@Resolver()
class TwoResults {
  @Query()
  a(): Result<User, AppError> {
    return success;
  }

  @Query()
  b(): Result<Post, AppError> {
    return { type: 'Success', value: post };
  }
}

@Resolver()
class NullableResult {
  @Query()
  f(): Result<User, AppError> | null {
    return null;
  }
}

@Resolver()
class OnePage {
  @Query()
  f(): Page<User> {
    return { items: [ada], total: 1 };
  }
}

@Resolver()
class TwoPages {
  @Query()
  a(): Page<User> {
    return { items: [ada], total: 1 };
  }

  @Query()
  b(): Page<Post> {
    return { items: [post], total: 1 };
  }
}

@Resolver()
class ResultList {
  @Query()
  f(): Result<User, AppError>[] {
    return [success];
  }
}

@Resolver()
class InferredAnonymousUnion {
  @Query()
  f() {
    return Math.random() > 2 ? success : failure;
  }
}

@Resolver()
class InferredNamedUnion {
  @Query()
  f() {
    return loadUser();
  }
}

@Resolver()
class InferredNamedObject {
  @Query()
  f() {
    return ada;
  }
}

@Resolver()
class ResultProperty {
  @Query()
  f(): Wrapper {
    return { result: success };
  }
}

@Resolver()
class DirectUnion {
  @Query()
  f(): Pet {
    return cat;
  }
}

@Resolver()
class PromisedNullableUnion {
  @Query()
  f(): Promise<Pet | null> {
    return Promise.resolve(null);
  }
}

@Resolver()
class ResultOfString {
  @Query()
  f(): Result<string, AppError> {
    return { type: 'Success', value: 's' };
  }
}

@Resolver()
class ResultOfList {
  @Query()
  f(): Result<User[], AppError> {
    return { type: 'Success', value: [ada] };
  }
}

@Resolver()
class ResultOfUnion {
  @Query()
  f(): Result<Pet, AppError> {
    return { type: 'Success', value: cat };
  }
}

@Resolver()
class ResultOfNullable {
  @Query()
  f(): Result<User | null, AppError> {
    return { type: 'Success', value: null };
  }
}

const owner: Owner = { user: ada, posts: [post], inline: { a: 'a' }, maybe: null, pet: cat };

@Resolver()
class NestedNamed {
  @Query()
  f(): Owner {
    return owner;
  }
}

@Resolver()
class InterfaceProperty {
  @Query()
  f(): HasInterface {
    return { i: { id: '1' } };
  }
}

@Resolver()
class InlineReturn {
  @Query()
  f(): { readonly user: User } {
    return { user: ada };
  }
}

@Resolver()
class SameTypeTwice {
  @Query()
  a(): User {
    return ada;
  }

  @Query()
  b(): Owner {
    return owner;
  }
}

@Resolver()
class OptionalUnionProperty {
  @Query()
  f(): PetHolder {
    return {};
  }
}

@Resolver()
class UnionList {
  @Query()
  f(): readonly Pet[] {
    return [cat];
  }
}

@Resolver()
class IndistinguishableUnionMembers {
  @Query()
  f(): Entry {
    return { kind: 'paid', payload: { amount: 1 } };
  }
}

@Resolver()
class InlineUnion {
  @Query()
  f(): Cat | Dog {
    return cat;
  }
}

@Resolver()
class MixedNullableUnion {
  @Query()
  f(): Result<User, AppError> | Pet | null {
    return null;
  }
}

@Resolver()
class AnonymousTypeArgument {
  @Query()
  f(): Page<{ readonly id: string }> {
    return { items: [], total: 0 };
  }
}

@Resolver()
class ConcatenatedNameCollision {
  @Query()
  a(): Pair<A, BC> {
    return { left: { a: 'a' }, right: { bc: 'bc' } };
  }

  @Query()
  b(): Pair<AB, C> {
    return { left: { ab: 'ab' }, right: { c: 'c' } };
  }
}

@Resolver()
class SameNameTwoModules {
  @Query()
  a(): User {
    return ada;
  }

  @Query()
  b(): OtherUser {
    return { id: '2', email: 'grace@example.com' };
  }
}

@Resolver()
class SameGenericNameTwoModules {
  @Query()
  a(): Page<Post> {
    return { items: [post], total: 1 };
  }

  @Query()
  b(): OtherPage<Post> {
    return { nodes: [post] };
  }
}

@Resolver()
class RootAndUnionMember {
  @Query()
  a(): Cat {
    return cat;
  }

  @Query()
  b(): Pet {
    return cat;
  }
}

@Resolver()
class Recursive {
  @Query()
  f(): Tree {
    return { leaf: 'leaf' };
  }
}

@Resolver()
class BrandProperty {
  @Query()
  f(): Branded {
    return { [brand]: 'Branded', id: '1' };
  }
}

abstract class UserQueries {
  @Query()
  inherited(): User {
    return ada;
  }
}

@Resolver()
class InheritedMethod extends UserQueries {}

@Resolver()
class ScalarInOtherModule {
  @Query()
  f(): Priced {
    return { label: 'subtotal', amount: { cents: 1299 } };
  }
}

@Resolver()
class ScalarTypeArgument {
  @Query()
  f(): Result<GqlOutput<typeof CentsScalar>, AppError> {
    return { type: 'Success', value: { cents: 1299 } };
  }
}

@Resolver()
class ScalarInAnnotation {
  @Query()
  f(): Promise<readonly GqlOutput<typeof CentsScalar>[] | null> {
    return Promise.resolve(null);
  }
}

@Resolver()
class ScalarAlias {
  @Query()
  f(): Invoice {
    return { total: { cents: 1299 } };
  }
}

@Resolver()
class GenericParentField {
  @Query()
  f(): Page<User> {
    return { items: [ada], total: 1 };
  }

  @ResolveField()
  pageCount(_parent: Page<User>): number {
    return 1;
  }
}

@Resolver()
class GenericInterface {
  @Query()
  f(): IBox<User> {
    return { boxed: ada };
  }
}

@Resolver()
class GenericClass {
  @Query()
  f(): CBox<User> {
    return new CBox(ada);
  }
}

@Resolver()
class EnumRoots {
  @Query()
  plain(): State {
    return 'active';
  }

  @Query()
  nullable(): State | null {
    return null;
  }

  @Query()
  aliasedNullable(): MaybeState {
    return null;
  }
}

@Resolver()
class UtilityType {
  @Query()
  f(): Partial<User> {
    return { id: '1' };
  }
}

@Resolver()
class NullableUnionAlias {
  @Query()
  f(): MaybePet {
    return null;
  }
}

@Resolver()
class NullableScalarAlias {
  @Query()
  f(): Refund {
    return { amount: null };
  }
}

@Resolver()
class EnumTypeArgument {
  @Query()
  f(): Page<State> {
    return { items: ['active'], total: 1 };
  }
}

@Resolver()
class NullableBoolean {
  @Query()
  f(): Flagged {
    return { flag: null };
  }
}

@Resolver()
class ParentNamedAfterItsPath {
  @Query()
  f(): Cart {
    return { items: [{ sku: 'sku' }] };
  }

  @ResolveField()
  label(parent: CartItems): string {
    return parent.sku;
  }
}

@Resolver()
class QueryItemSku {
  @Query()
  item(): { readonly sku: string } {
    return { sku: 'sku' };
  }
}

@Resolver()
class MutationItemSku {
  @Mutation()
  item(): { readonly sku: string } {
    return { sku: 'sku' };
  }
}

@Resolver()
class MutationItemQty {
  @Mutation()
  item(): { readonly qty: number } {
    return { qty: 1 };
  }
}

@Resolver()
class NestedInlinePathCollision {
  @Query()
  f(): Basket {
    return { order: { itemDetails: { sku: 'sku' } }, item: { details: { qty: 1 } } };
  }
}

@Resolver()
class SharedTypeWithField {
  @Query()
  one(): User {
    return ada;
  }

  @Query()
  many(): readonly User[] {
    return [ada];
  }

  @ResolveField()
  handle(parent: User): string {
    return `@${parent.name}`;
  }
}

@Resolver()
class LiteralTypeArgument {
  @Query()
  f(): Item<'paid', Paid> {
    return { kind: 'paid', payload: { amount: 1 } };
  }
}

@Resolver()
class SubsetUnionMember {
  @Query()
  f(): Doc {
    return { id: '1' };
  }
}

@Resolver()
class OptionalOnlyUnionMembers {
  @Query()
  f(): Contact {
    return { id: '1' };
  }
}

@Resolver()
class OptionalFieldUnionMember {
  @Query()
  f(): Shape {
    return { radius: 1 };
  }
}

@Resolver()
class FieldOnUnionMember {
  @ResolveField()
  area(parent: Circle): number {
    return parent.radius * parent.radius * 3;
  }

  @Query()
  f(): Shape {
    return { radius: 1 };
  }
}

@Resolver()
class ScalarThroughBarrel {
  @Query()
  direct(): Invoice {
    return { total: { cents: 1299 } };
  }

  @Query()
  barrel(): Shipping {
    return { fee: { cents: 500 } };
  }
}

@Resolver()
class ScalarNameCollision {
  @Query()
  a(): Invoice {
    return { total: { cents: 1299 } };
  }

  @Query()
  b(): Rival {
    return { fee: { cents: 500 } };
  }
}

@Resolver()
class BooleanTypeArgument {
  @Query()
  plain(): Box<boolean> {
    return { value: true };
  }

  @Query()
  nullable(): Box<boolean | null> {
    return { value: null };
  }
}

@Resolver()
class UnionParentField {
  @Query()
  f(): Pet {
    return cat;
  }

  @ResolveField()
  sound(_parent: Pet): string {
    return 'sound';
  }
}

@Resolver()
class TsEnum {
  @Query()
  root(): Level {
    return Level.Low;
  }

  @Query()
  holder(): Leveled {
    return { level: Level.High };
  }
}

@Resolver()
class NullableEnumAlias {
  @Query()
  f(): MaybeActive {
    return null;
  }
}

@Resolver()
class RecordTypeArgument {
  @Query()
  f(): Record<'a' | 'b', User> {
    return { a: ada, b: ada };
  }
}

@Resolver()
class GenericResolver<T extends User> {
  @Query()
  f(): Page<T> {
    return { items: [], total: 0 };
  }
}

@Resolver()
class AliasOfInstantiation {
  @Query()
  f(): UserPage {
    return { items: [ada], total: 1 };
  }

  @ResolveField()
  pageCount(_parent: UserPage): number {
    return 1;
  }
}

@Resolver()
class ReadonlyUtility {
  @Query()
  f(): Readonly<User> {
    return ada;
  }
}

@Resolver()
class ScalarThroughPromiseAlias {
  @Query()
  f(): Later<GqlOutput<typeof CentsScalar>> {
    return Promise.resolve({ cents: 1299 });
  }
}

@Resolver()
class InferredInlineObject {
  @Query()
  f() {
    return { user: ada };
  }
}

@Resolver()
class FailingResult {
  @Query()
  f(): Result<User, AppError> {
    return failure;
  }
}

@Resolver()
class ConditionalOnNull {
  @Query()
  a(): Choice<string | null> {
    return { gamma: 'gamma' };
  }

  @Query()
  b(): Choice<string | undefined> {
    return { gamma: 'gamma' };
  }
}

@Resolver()
class ConditionalOnReadonly {
  @Query()
  a(): Mutability<string[]> {
    return { gamma: 'gamma' };
  }

  @Query()
  b(): Mutability<readonly string[]> {
    return { gamma: 'gamma' };
  }
}

@Resolver()
class ConditionalProperty {
  @Query()
  a(): Nullability<string | null> {
    return { picked: { alpha: 'alpha' } };
  }

  @Query()
  b(): Nullability<string | undefined> {
    return { picked: { beta: 'beta' } };
  }
}

@Resolver()
class SameNameArrayArguments {
  @Query()
  a(): Box<User[]> {
    return { value: [ada] };
  }

  @Query()
  b(): Box<OtherUser[]> {
    return { value: [] };
  }
}

@Resolver()
class LocalAliasOnce {
  @Query()
  f() {
    return toFlags(ada);
  }
}

@Resolver()
class LocalAliasTwice {
  @Query()
  a() {
    return toFlags(ada);
  }

  @Query()
  b() {
    return toFlags(post);
  }
}

@Resolver()
class LocalAliasSameKeys {
  @Query()
  a() {
    return wrapValue(ada);
  }

  @Query()
  b() {
    return wrapValue(post);
  }
}

const leafCategory: Category = { name: 'Chairs', children: [] };

@Resolver()
class RecursiveObject {
  @Query()
  f(): Category {
    return { name: 'Furniture', children: [leafCategory] };
  }
}

@Resolver()
class RecursiveObjectList {
  @Query()
  f(): Category[] {
    return [{ name: 'Furniture', children: [leafCategory] }];
  }
}

declare const handleKey: unique symbol;
type Handle = { readonly [handleKey]: string };

@Resolver()
class ResolveFieldOnlyField {
  @Query()
  f(): Handle {
    return { [handleKey]: 'h' } as Handle;
  }

  @ResolveField()
  label(_parent: Handle): string {
    return 'label';
  }
}

interface NodeHolder {
  node: { value: string; children: NodeHolder['node'][] };
}

@Resolver()
class UnnamedRecursiveObject {
  @Query()
  f(): NodeHolder['node'][] {
    return [];
  }
}

@Resolver()
class RecursiveGeneric {
  @Query()
  f(): TreeNode<User> {
    return { value: ada, children: [{ value: ada, children: [] }] };
  }
}

@Resolver()
class MutuallyRecursiveObjects {
  @Query()
  f(): Author {
    return { name: 'Ada', articles: [{ title: 'Notes', author: null }] };
  }
}

@Resolver()
class DeepChain {
  @Query()
  f(): Result<Page<Purchase>, AppError> {
    const product: Product = { vendor: { address: { city: { name: 'Kyoto' } } } };
    return { type: 'Success', value: { items: [{ lines: [{ product }] }], total: 1 } };
  }
}

const low: Low = { value: 'low' };

@Resolver()
class Diamond {
  @Query()
  f(): Top {
    return { left: { first: low, second: low }, right: { first: low, second: low } };
  }
}

@Resolver()
class UnboundedGeneric {
  @Query()
  f(): Deep<string> {
    return { next: null };
  }
}

type Flag<T extends string> = T | 'none';

@Resolver()
class GenericEnumRoots {
  @Query()
  on(): Flag<'on'> {
    return 'on';
  }

  @Query()
  off(): Flag<'off'> {
    return 'off';
  }
}

type Twice<A, B> = { readonly left: A; readonly right: B };
type Doubling<T> = { readonly next: Doubling<Twice<T, T>> | null };

@Resolver()
class DoublingGeneric {
  @Query()
  f(): Doubling<string> {
    return { next: null };
  }
}

@Resolver()
class TypeChangingMappedIntersection {
  @Query()
  f(): Labels {
    return { total: 'twelve', extra: 'extra' };
  }
}

@Resolver()
class TypeChangingMappedInterface {
  @Query()
  f(): LabelsInterface {
    return { total: 'twelve', extra: 'extra' };
  }
}

abstract class PricedQueries {
  @Query()
  price(): GqlOutput<typeof CentsScalar> {
    return { cents: 1299 };
  }
}

@Resolver()
class InheritedScalar extends PricedQueries {}

@Resolver()
class ScalarInParentheses {
  @Query()
  f(): Ledger {
    return { entries: [{ cents: 1 }, null], generic: [null, { cents: 2 }], paren: { cents: 3 } };
  }
}

@Resolver()
class ScalarOnGetter {
  @Query()
  f(): Receipt {
    return new Receipt('lunch');
  }
}

@Resolver()
class ScalarThroughMappedTypes {
  @Query()
  readonly(): Readonly<Invoice> {
    return { total: { cents: 1299 } };
  }

  @Query()
  partial(): Partial<Priced> {
    return { amount: { cents: 500 } };
  }
}

@Resolver()
class ScalarOnClassProperties {
  @Query()
  f(): Tab {
    return new Tab({ cents: 1 });
  }
}

@Resolver()
class ScalarThroughKeptProperties {
  @Query()
  f(): KeptScalars {
    const total = { cents: 1 };
    return {
      required: { total, lines: [total] },
      picked: { amount: total },
      omitted: { amount: total },
      intersected: { total, at: 'noon' },
      extended: { amount: total, note: 'paid', memo: 'memo' },
    };
  }
}

@Resolver()
class ScalarInMergedInterface {
  @Query()
  f(): Bill {
    return { amount: { cents: 700 }, note: 'paid' };
  }
}

@Resolver()
class OptionalFieldOverlap {
  @Query()
  f(): Figure {
    return { radius: 1, side: 2 };
  }
}

@Resolver()
class SameShapedClasses {
  @Query()
  f(): Litter {
    return new Kitten('Tama');
  }
}

@Resolver()
class ClassesWithAccessors {
  @Query()
  f(): Sighting {
    return new Sparrow(20);
  }
}

@Resolver()
class AccessorDeclaredByAnotherMember {
  @Query()
  f(): Chorus {
    return new Sparrow(20);
  }
}

@Resolver()
class QueryItemStatus {
  @Query('item')
  a(): { readonly status: 'in-stock' | 'absent' } {
    return { status: 'in-stock' };
  }
}

@Resolver()
class MutationItemStatus {
  @Mutation('item')
  b(): { readonly status: 'in_stock' | 'absent' } {
    return { status: 'in_stock' };
  }
}

@Resolver()
class EnumListInGeneric {
  @Query()
  f(): EnumPage<Stock> {
    return { items: ['in-stock', 'absent'] };
  }
}

@Resolver()
class EnumFromFieldResolver {
  @Query()
  f(): User {
    return ada;
  }

  @ResolveField()
  stock(_parent: User): readonly Stock[] {
    return ['in-stock', 'absent'];
  }
}

@Resolver()
class EnumValueCollision {
  @Query()
  f(): Cased {
    return { value: 'foo' };
  }
}

@Resolver()
class NestedEnumList {
  @Query()
  f(): readonly (readonly State[])[] {
    return [['active']];
  }
}

@Resolver()
class ReservedFieldName {
  @Query()
  f(): Reserved {
    return { __typename: 'Reserved', id: '1' };
  }
}

@Resolver()
class OnlyBrandProperty {
  @Query()
  f(): OnlyBrand {
    return { [stamp]: true };
  }
}

@Resolver()
class MutationOnly {
  @Mutation()
  rename(): User {
    return ada;
  }
}

@Resolver()
class AliasReturnedGenericParent {
  @Query()
  f(): UserPage {
    return { items: [ada], total: 1 };
  }

  @ResolveField()
  pageCount(_parent: Page<User>): number {
    return 1;
  }
}

@Resolver()
class MappedParentField {
  @Query()
  f(): User {
    return ada;
  }

  @ResolveField()
  upper(parent: Readonly<User>): string {
    return parent.name.toUpperCase();
  }
}

@Resolver()
class UnreturnedParentField {
  @Query()
  f(): User {
    return ada;
  }

  @ResolveField()
  extra(_parent: Post): number {
    return 1;
  }
}

@Resolver()
class InferredFieldObject {
  @Query()
  f(): User {
    return ada;
  }

  @ResolveField()
  profile(parent: User) {
    return { name: parent.id };
  }
}

@Resolver()
class ChainedFields {
  @ResolveField()
  words(parent: Post): number {
    return parent.title.split(' ').length;
  }

  @ResolveField()
  latest(_parent: User): Post {
    return post;
  }

  @Query()
  f(): User {
    return ada;
  }
}

@Resolver()
class NullableArrayAlias {
  @Query()
  aliased(): Box<Users | null> {
    return { value: null };
  }

  @Query()
  inline(): Box<readonly User[] | null> {
    return { value: null };
  }

  @Query()
  plain(): Box<Users> {
    return { value: [ada] };
  }
}

@Resolver()
class TwoLevelNullableAlias {
  @Query()
  one(): NullablePet {
    return null;
  }

  @Query()
  two(): OptionalNullablePet {
    return undefined;
  }
}

@Resolver()
class NestedMultiKeyPick {
  @Query()
  f(): PickHolder {
    return { picked: { email: 'ada@example.com', plan: 'free' } };
  }
}

@Resolver()
class NestedMultiKeyOmit {
  @Query()
  f(): OmitHolder {
    return { rest: { id: '1' } };
  }
}

@Resolver()
class AliasedMultiKeyPick {
  @Query()
  f(): ContactHolder {
    return { contact: { email: 'ada@example.com', plan: 'free' } };
  }
}

@Resolver()
class RootMultiKeyPick {
  @Query()
  f(): Pick<Account, 'email' | 'plan'> {
    return { email: 'ada@example.com', plan: 'free' };
  }
}

@Resolver()
class SingleKeyPick {
  @Query()
  f(): Pick<Account, 'email'> {
    return { email: 'ada@example.com' };
  }
}

@Resolver()
class GenericClassReturn<T extends User> {
  @Query()
  f(): T {
    return ada as T;
  }
}

@Resolver()
class GenericMethodReturn {
  @Query()
  f<T extends User>(): T {
    return ada as T;
  }
}

@Resolver()
class GenericMethodTypeArgument {
  @Query()
  f<T extends User>(): Page<T> {
    return { items: [], total: 0 };
  }
}

@Resolver()
class OptionalNullableUnionAlias {
  @Query()
  holder(): MaybePetHolder {
    return {};
  }

  @Query()
  direct(): MaybePet | undefined {
    return undefined;
  }

  @Query()
  promised(): Promise<MaybePet | undefined> {
    return Promise.resolve(cat);
  }
}

@Resolver()
class OptionalTwoLevelNullableAlias {
  @Query()
  f(): NullablePet | undefined {
    return undefined;
  }
}

@Resolver()
class LocalChainFirst {
  @Query()
  chain() {
    return linkOf(ada).chain;
  }
}

@Resolver()
class LocalKnotFirst {
  @Query()
  knot() {
    return linkOf(ada).knot;
  }
}

@Resolver()
class LocalChainAfterKnot {
  @Query()
  chain(_knot?: typeof postLinks.knot) {
    return postLinks.chain;
  }
}

@Resolver()
class SameNamedEnumMembers {
  @Query()
  a(): Leveling<Level.Low> {
    return { alpha: 'a' };
  }

  @Query()
  b(): Leveling<OtherLevel.Low> {
    return { beta: 'b' };
  }
}

@Resolver()
class LocalTypeOptionality {
  @Query()
  a() {
    return keepOf<Sparse>({});
  }

  @Query()
  b() {
    return keepOf<Dense>({ note: undefined });
  }
}

@Resolver()
class UnboundedSibling {
  @Query()
  f(): Sheet {
    return { cover: { title: 'Q1', [stamp]: { next: null } }, owner: ada };
  }
}

@Resolver()
class ListOfItself {
  @Query()
  f(): Grid {
    return { cells: [], owner: ada };
  }
}

@Resolver()
class ListOfItselfArgument {
  @Query()
  f(): Box<Matrix> {
    return { value: [] };
  }
}

@Resolver()
class RootNamedTypeExtended {
  @Query()
  f(): ExtendedPlan {
    return { id: '1' };
  }
}

@Resolver()
class RootNamedType {
  @Query()
  f(): Subscription {
    return { id: '1' };
  }
}

@Resolver()
class RootNamedTypeAlias {
  @Query()
  f(): Plan {
    return { id: '1' };
  }
}

type Resolvers = Parameters<typeof generateGraphqlRuntimeForResolvers>[0];
type Failed = { readonly error: string };

const tsconfig = resolve(__dirname, '../tsconfig.json');

const normalizeMessage = (message: string): string =>
  message.replaceAll(`${__dirname}/`, '').replaceAll(/(\.ts)(:\d+)+/g, '$1');

const toFailed = (error: unknown): Failed => ({
  error: error instanceof Error ? normalizeMessage(error.message) : String(error),
});

const observeSchema = async (resolvers: Resolvers): Promise<string | Failed> => {
  try {
    const runtime = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
    const unions = runtime.unions ?? {};
    const manifest = Object.keys(unions).length > 0 ? `# unions ${JSON.stringify(unions)}\n` : '';
    return `\n${runtime.schemaSdl}${manifest}`;
  } catch (error) {
    return toFailed(error);
  }
};

const observeExecution = async (resolvers: Resolvers, query: string): Promise<unknown> => {
  try {
    const runtime = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
    const result = await executeGraphqlRequest({
      runtime,
      resolvers,
      resolveResolver: (resolver) => new resolver() as object,
      request: { query },
    });
    return JSON.parse(JSON.stringify(result));
  } catch (error) {
    return toFailed(error);
  }
};

type SchemaRow = {
  readonly label: string;
  readonly resolvers: Resolvers;
  readonly expected: string | Failed;
};

const schemaRows: readonly SchemaRow[] = [
  {
    label: 'Result<User, AppError>',
    resolvers: [DirectResult],
    expected: `
type Query {
  f: ResultUserAppError!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessUser {
  type: String!
  value: User!
}

type User {
  id: String!
  name: String!
}

union ResultUserAppError = FailureAppError | SuccessUser
# unions {"ResultUserAppError":{"FailureAppError":["type","error"],"SuccessUser":["type","value"]}}
`,
  },
  {
    label: 'Promise<Result<User, AppError>>',
    resolvers: [PromisedResult],
    expected: `
type Query {
  f: ResultUserAppError!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessUser {
  type: String!
  value: User!
}

type User {
  id: String!
  name: String!
}

union ResultUserAppError = FailureAppError | SuccessUser
# unions {"ResultUserAppError":{"FailureAppError":["type","error"],"SuccessUser":["type","value"]}}
`,
  },
  {
    label: 'alias of Promise<Result<T, E>>',
    resolvers: [PromiseAliasResult],
    expected: `
type Query {
  f: ResultUserAppError!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessUser {
  type: String!
  value: User!
}

type User {
  id: String!
  name: String!
}

union ResultUserAppError = FailureAppError | SuccessUser
# unions {"ResultUserAppError":{"FailureAppError":["type","error"],"SuccessUser":["type","value"]}}
`,
  },
  {
    label: 'alias renaming a Result',
    resolvers: [RenamedResult],
    expected: `
type Query {
  f: UserPayload!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessUser {
  type: String!
  value: User!
}

type User {
  id: String!
  name: String!
}

union UserPayload = FailureAppError | SuccessUser
# unions {"UserPayload":{"FailureAppError":["type","error"],"SuccessUser":["type","value"]}}
`,
  },
  {
    label: 'alias of an alias of a Result',
    resolvers: [TwiceRenamedResult],
    expected: `
type Query {
  f: UserPayload!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessUser {
  type: String!
  value: User!
}

type User {
  id: String!
  name: String!
}

union UserPayload = FailureAppError | SuccessUser
# unions {"UserPayload":{"FailureAppError":["type","error"],"SuccessUser":["type","value"]}}
`,
  },
  {
    label: 'Promise<Cat | Dog> behind an alias',
    resolvers: [PromisedUnion],
    expected: `
type Query {
  f: Pet!
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union Pet = Cat | Dog
# unions {"Pet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'two instantiations of Result',
    resolvers: [TwoResults],
    expected: `
type Query {
  a: ResultUserAppError!
  b: ResultPostAppError!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessUser {
  type: String!
  value: User!
}

type User {
  id: String!
  name: String!
}

type SuccessPost {
  type: String!
  value: Post!
}

type Post {
  id: String!
  title: String!
}

union ResultUserAppError = FailureAppError | SuccessUser

union ResultPostAppError = FailureAppError | SuccessPost
# unions {"ResultUserAppError":{"FailureAppError":["type","error"],"SuccessUser":["type","value"]},"ResultPostAppError":{"FailureAppError":["type","error"],"SuccessPost":["type","value"]}}
`,
  },
  {
    label: 'Result | null',
    resolvers: [NullableResult],
    expected: `
type Query {
  f: ResultUserAppError
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessUser {
  type: String!
  value: User!
}

type User {
  id: String!
  name: String!
}

union ResultUserAppError = FailureAppError | SuccessUser
# unions {"ResultUserAppError":{"FailureAppError":["type","error"],"SuccessUser":["type","value"]}}
`,
  },
  {
    label: 'Page<User>',
    resolvers: [OnePage],
    expected: `
type Query {
  f: PageUser!
}

type PageUser {
  items: [User!]!
  total: Float!
}

type User {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'two instantiations of Page',
    resolvers: [TwoPages],
    expected: `
type Query {
  a: PageUser!
  b: PagePost!
}

type PageUser {
  items: [User!]!
  total: Float!
}

type User {
  id: String!
  name: String!
}

type PagePost {
  items: [Post!]!
  total: Float!
}

type Post {
  id: String!
  title: String!
}
`,
  },
  {
    label: 'array of Result',
    resolvers: [ResultList],
    expected: `
type Query {
  f: [ResultUserAppError!]!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessUser {
  type: String!
  value: User!
}

type User {
  id: String!
  name: String!
}

union ResultUserAppError = FailureAppError | SuccessUser
# unions {"ResultUserAppError":{"FailureAppError":["type","error"],"SuccessUser":["type","value"]}}
`,
  },
  {
    label: 'un-annotated return inferring an anonymous union',
    resolvers: [InferredAnonymousUnion],
    expected: {
      error:
        'GraphQL union Failure<AppError> | Success<User> has no name. Declare it as a type alias (type X = A | B) and return the alias.',
    },
  },
  {
    label: 'un-annotated return inferring a named union',
    resolvers: [InferredNamedUnion],
    expected: `
type Query {
  f: ResultUserAppError!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessUser {
  type: String!
  value: User!
}

type User {
  id: String!
  name: String!
}

union ResultUserAppError = FailureAppError | SuccessUser
# unions {"ResultUserAppError":{"FailureAppError":["type","error"],"SuccessUser":["type","value"]}}
`,
  },
  {
    label: 'un-annotated return inferring a named object',
    resolvers: [InferredNamedObject],
    expected: `
type Query {
  f: User!
}

type User {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'Result as a property',
    resolvers: [ResultProperty],
    expected: `
type Query {
  f: Wrapper!
}

type Wrapper {
  result: ResultUserAppError!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessUser {
  type: String!
  value: User!
}

type User {
  id: String!
  name: String!
}

union ResultUserAppError = FailureAppError | SuccessUser
# unions {"ResultUserAppError":{"FailureAppError":["type","error"],"SuccessUser":["type","value"]}}
`,
  },
  {
    label: 'union alias',
    resolvers: [DirectUnion],
    expected: `
type Query {
  f: Pet!
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union Pet = Cat | Dog
# unions {"Pet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'Promise<Pet | null>',
    resolvers: [PromisedNullableUnion],
    expected: `
type Query {
  f: Pet
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union Pet = Cat | Dog
# unions {"Pet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'Result<string, E>',
    resolvers: [ResultOfString],
    expected: `
type Query {
  f: ResultStringAppError!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessString {
  type: String!
  value: String!
}

union ResultStringAppError = FailureAppError | SuccessString
# unions {"ResultStringAppError":{"FailureAppError":["type","error"],"SuccessString":["type","value"]}}
`,
  },
  {
    label: 'Result<User[], E>',
    resolvers: [ResultOfList],
    expected: `
type Query {
  f: ResultUserListAppError!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessUserList {
  type: String!
  value: [User!]!
}

type User {
  id: String!
  name: String!
}

union ResultUserListAppError = FailureAppError | SuccessUserList
# unions {"ResultUserListAppError":{"FailureAppError":["type","error"],"SuccessUserList":["type","value"]}}
`,
  },
  {
    label: 'Result<Pet, E>',
    resolvers: [ResultOfUnion],
    expected: `
type Query {
  f: ResultPetAppError!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessPet {
  type: String!
  value: Pet!
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union ResultPetAppError = FailureAppError | SuccessPet

union Pet = Cat | Dog
# unions {"ResultPetAppError":{"FailureAppError":["type","error"],"SuccessPet":["type","value"]},"Pet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'Result<User | null, E>',
    resolvers: [ResultOfNullable],
    expected: `
type Query {
  f: ResultUserOrNullAppError!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessUserOrNull {
  type: String!
  value: User
}

type User {
  id: String!
  name: String!
}

union ResultUserOrNullAppError = FailureAppError | SuccessUserOrNull
# unions {"ResultUserOrNullAppError":{"FailureAppError":["type","error"],"SuccessUserOrNull":["type","value"]}}
`,
  },
  {
    label: 'nested named types',
    resolvers: [NestedNamed],
    expected: `
type Query {
  f: Owner!
}

type Owner {
  user: User!
  posts: [Post!]!
  inline: OwnerInline!
  maybe: User
  pet: Pet!
}

type User {
  id: String!
  name: String!
}

type Post {
  id: String!
  title: String!
}

type OwnerInline {
  a: String!
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union Pet = Cat | Dog
# unions {"Pet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'interface property',
    resolvers: [InterfaceProperty],
    expected: `
type Query {
  f: HasInterface!
}

type HasInterface {
  i: IUser!
}

type IUser {
  id: String!
}
`,
  },
  {
    label: 'inline anonymous object return',
    resolvers: [InlineReturn],
    expected: `
type Query {
  f: FPayload!
}

type FPayload {
  user: User!
}

type User {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'same named type in two places',
    resolvers: [SameTypeTwice],
    expected: `
type Query {
  a: User!
  b: Owner!
}

type User {
  id: String!
  name: String!
}

type Owner {
  user: User!
  posts: [Post!]!
  inline: OwnerInline!
  maybe: User
  pet: Pet!
}

type Post {
  id: String!
  title: String!
}

type OwnerInline {
  a: String!
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union Pet = Cat | Dog
# unions {"Pet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'optional union property',
    resolvers: [OptionalUnionProperty],
    expected: `
type Query {
  f: PetHolder!
}

type PetHolder {
  pet: Pet
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union Pet = Cat | Dog
# unions {"Pet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'array of union',
    resolvers: [UnionList],
    expected: `
type Query {
  f: [Pet!]!
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union Pet = Cat | Dog
# unions {"Pet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'union members told apart only by a literal type',
    resolvers: [IndistinguishableUnionMembers],
    expected: {
      error:
        'GraphQL union Entry cannot tell Item<"note", Note> from Item<"paid", Paid>: a value of Item<"note", Note> can have every field that identifies Item<"paid", Paid> (kind, payload). The runtime picks the member whose required fields are all own properties of the value, so give each member a required field that no other member declares.',
    },
  },
  {
    label: 'inline anonymous union',
    resolvers: [InlineUnion],
    expected: {
      error:
        'GraphQL union Cat | Dog has no name. Declare it as a type alias (type X = A | B) and return the alias.',
    },
  },
  {
    label: 'Result | Pet | null',
    resolvers: [MixedNullableUnion],
    expected: {
      error:
        'GraphQL union Cat | Dog | Failure<AppError> | Success<User> has no name. Declare it as a type alias (type X = A | B) and return the alias.',
    },
  },
  {
    label: 'anonymous type argument',
    resolvers: [AnonymousTypeArgument],
    expected: {
      error:
        'Cannot name the GraphQL type for Page<{ readonly id: string; }>: its type argument { readonly id: string; } has no name. Declare a named type for the argument and pass that instead.',
    },
  },
  {
    label: 'different instantiations concatenating to one name',
    resolvers: [ConcatenatedNameCollision],
    expected: {
      error:
        'GraphQL type name conflict: PairABC names both Pair<A, BC> (return-type-contract.test.ts) and Pair<AB, C> (return-type-contract.test.ts)',
    },
  },
  {
    label: 'same type name in two modules',
    resolvers: [SameNameTwoModules],
    expected: {
      error:
        'GraphQL type name conflict: User names both User (return-type-contract.test.ts) and User (test/fixtures/return-type-other-module.types.ts)',
    },
  },
  {
    label: 'same generic type name in two modules',
    resolvers: [SameGenericNameTwoModules],
    expected: {
      error:
        'GraphQL type name conflict: PagePost names both Page<Post> (return-type-contract.test.ts) and Page<Post> (test/fixtures/return-type-other-module.types.ts)',
    },
  },
  {
    label: 'root type that is also a union member',
    resolvers: [RootAndUnionMember],
    expected: `
type Query {
  a: Cat!
  b: Pet!
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union Pet = Cat | Dog
# unions {"Pet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'recursive union',
    resolvers: [Recursive],
    expected: `
type Query {
  f: Tree!
}

type Branch {
  children: [Tree!]!
}

type Leaf {
  leaf: String!
}

union Tree = Branch | Leaf
# unions {"Tree":{"Branch":["children"],"Leaf":["leaf"]}}
`,
  },
  {
    label: 'unique symbol brand property',
    resolvers: [BrandProperty],
    expected: `
type Query {
  f: Branded!
}

type Branded {
  id: String!
}
`,
  },
  {
    label: 'method inherited from a base class',
    resolvers: [InheritedMethod],
    expected: `
type Query {
  inherited: User!
}

type User {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'scalar property declared in another module with an aliased import',
    resolvers: [ScalarInOtherModule],
    expected: `
type Query {
  f: Priced!
}

scalar Cents

type Priced {
  label: String!
  amount: Cents!
}
`,
  },
  {
    label: 'scalar passed as a type argument',
    resolvers: [ScalarTypeArgument],
    expected: `
type Query {
  f: ResultCentsValueAppError!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessCentsValue {
  type: String!
  value: CentsValue!
}

type CentsValue {
  cents: Float!
}

union ResultCentsValueAppError = FailureAppError | SuccessCentsValue
# unions {"ResultCentsValueAppError":{"FailureAppError":["type","error"],"SuccessCentsValue":["type","value"]}}
`,
  },
  {
    label: 'scalar in the return annotation behind Promise, array and null',
    resolvers: [ScalarInAnnotation],
    expected: `
type Query {
  f: [Cents!]
}

scalar Cents
`,
  },
  {
    label: 'scalar behind a type alias',
    resolvers: [ScalarAlias],
    expected: `
type Query {
  f: Invoice!
}

scalar Cents

type Invoice {
  total: Cents!
  lines: [Cents!]
}
`,
  },
  {
    label: '@ResolveField on a generic parent',
    resolvers: [GenericParentField],
    expected: `
type Query {
  f: PageUser!
}

type PageUser {
  items: [User!]!
  total: Float!
  pageCount: Float!
}

type User {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'generic interface',
    resolvers: [GenericInterface],
    expected: `
type Query {
  f: IBoxUser!
}

type IBoxUser {
  boxed: User!
}

type User {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'generic class',
    resolvers: [GenericClass],
    expected: `
type Query {
  f: CBoxUser!
}

type CBoxUser {
  boxed: User!
}

type User {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'string literal union roots',
    resolvers: [EnumRoots],
    expected: `
type Query {
  plain: State!
  nullable: State
  aliasedNullable: MaybeState
}

enum State {
  ACTIVE
  DISABLED
}

enum MaybeState {
  ACTIVE
  DISABLED
}
`,
  },
  {
    label: 'utility type',
    resolvers: [UtilityType],
    expected: `
type Query {
  f: PartialUser!
}

type PartialUser {
  id: String
  name: String
}
`,
  },
  {
    label: 'alias of a nullable union',
    resolvers: [NullableUnionAlias],
    expected: `
type Query {
  f: MaybePet
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union MaybePet = Cat | Dog
# unions {"MaybePet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'scalar behind an alias of a nullable scalar',
    resolvers: [NullableScalarAlias],
    expected: `
type Query {
  f: Refund!
}

scalar Cents

type Refund {
  amount: Cents
}
`,
  },
  {
    label: 'string literal union as a type argument',
    resolvers: [EnumTypeArgument],
    expected: `
type Query {
  f: PageState!
}

type PageState {
  items: [PageStateItems!]!
  total: Float!
}

enum PageStateItems {
  ACTIVE
  DISABLED
}
`,
  },
  {
    label: 'nullable boolean property',
    resolvers: [NullableBoolean],
    expected: `
type Query {
  f: Flagged!
}

type Flagged {
  flag: Boolean
}
`,
  },
  {
    label: '@ResolveField on a nested named type',
    resolvers: [ParentNamedAfterItsPath],
    expected: `
type Query {
  f: Cart!
}

type Cart {
  items: [CartItems!]!
}

type CartItems {
  sku: String!
  label: String!
}
`,
  },
  {
    label: 'literal type arguments',
    resolvers: [LiteralTypeArgument],
    expected: `
type Query {
  f: ItemPaidPaid!
}

type ItemPaidPaid {
  kind: String!
  payload: Paid!
}

type Paid {
  amount: Float!
}
`,
  },
  {
    label: 'union member whose required fields are a subset of another',
    resolvers: [SubsetUnionMember],
    expected: {
      error:
        'GraphQL union Doc cannot tell Detail from Summary: a value of Detail can have every field that identifies Summary (id). The runtime picks the member whose required fields are all own properties of the value, so give each member a required field that no other member declares.',
    },
  },
  {
    label: 'union members that differ only in optional fields',
    resolvers: [OptionalOnlyUnionMembers],
    expected: {
      error:
        'GraphQL union Contact cannot tell ByEmail from ByPhone: a value of ByEmail can have every field that identifies ByPhone (id). The runtime picks the member whose required fields are all own properties of the value, so give each member a required field that no other member declares.',
    },
  },
  {
    label: 'union member with an optional field',
    resolvers: [OptionalFieldUnionMember],
    expected: `
type Query {
  f: Shape!
}

type Circle {
  radius: Float!
  label: String
}

type Square {
  side: Float!
}

union Shape = Circle | Square
# unions {"Shape":{"Circle":["radius"],"Square":["side"]}}
`,
  },
  {
    label: '@ResolveField on a union member',
    resolvers: [FieldOnUnionMember],
    expected: `
type Query {
  f: Shape!
}

type Circle {
  radius: Float!
  label: String
  area: Float!
}

type Square {
  side: Float!
}

union Shape = Circle | Square
# unions {"Shape":{"Circle":["radius"],"Square":["side"]}}
`,
  },
  {
    label: '@ResolveField with a union parent',
    resolvers: [UnionParentField],
    expected: {
      error:
        '@ResolveField() UnionParentField.sound requires an object type as its parent, not a union',
    },
  },
  {
    label: 'two inline returns sharing a path name and a shape',
    resolvers: [QueryItemSku, MutationItemSku],
    expected: `
type Query {
  item: ItemPayload!
}

type Mutation {
  item: ItemPayload!
}

type ItemPayload {
  sku: String!
}
`,
  },
  {
    label: 'two inline returns sharing a path name with different shapes',
    resolvers: [QueryItemSku, MutationItemQty],
    expected: {
      error:
        'GraphQL type name conflict: ItemPayload names two different unnamed object types, { sku } and { qty }. Declare each as a named type.',
    },
  },
  {
    label: 'two nested inline objects sharing a path name with different shapes',
    resolvers: [NestedInlinePathCollision],
    expected: {
      error:
        'GraphQL type name conflict: OrderItemDetails names two different unnamed object types, { sku } and { qty }. Declare each as a named type.',
    },
  },
  {
    label: 'type with a @ResolveField returned by several resolvers',
    resolvers: [SharedTypeWithField, NestedNamed],
    expected: `
type Query {
  one: User!
  many: [User!]!
  f: Owner!
}

type User {
  id: String!
  name: String!
  handle: String!
}

type Owner {
  user: User!
  posts: [Post!]!
  inline: OwnerInline!
  maybe: User
  pet: Pet!
}

type Post {
  id: String!
  title: String!
}

type OwnerInline {
  a: String!
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union Pet = Cat | Dog
# unions {"Pet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'same scalar imported directly and through a barrel',
    resolvers: [ScalarThroughBarrel],
    expected: `
type Query {
  direct: Invoice!
  barrel: Shipping!
}

scalar Cents

type Invoice {
  total: Cents!
  lines: [Cents!]
}

type Shipping {
  fee: Cents!
}
`,
  },
  {
    label: 'two scalars with one GraphQL name',
    resolvers: [ScalarNameCollision],
    expected: {
      error:
        'GraphQL scalar name conflict: Cents names both CentsScalar (test/fixtures/return-type-scalar.ts) and OtherCentsScalar (test/fixtures/return-type-scalar.ts)',
    },
  },
  {
    label: 'boolean and nullable boolean type arguments',
    resolvers: [BooleanTypeArgument],
    expected: `
type Query {
  plain: BoxBoolean!
  nullable: BoxBooleanOrNull!
}

type BoxBoolean {
  value: Boolean!
}

type BoxBooleanOrNull {
  value: Boolean
}
`,
  },
  {
    label: 'TypeScript enum',
    resolvers: [TsEnum],
    expected: `
type Query {
  root: Level!
  holder: Leveled!
}

type Leveled {
  level: LeveledLevel!
}

enum Level {
  HIGH
  LOW
}

enum LeveledLevel {
  HIGH
  LOW
}
`,
  },
  {
    label: 'alias of a nullable string literal union alias',
    resolvers: [NullableEnumAlias],
    expected: `
type Query {
  f: State
}

enum State {
  ACTIVE
  DISABLED
}
`,
  },
  {
    label: 'Record type argument',
    resolvers: [RecordTypeArgument],
    expected: {
      error:
        'Cannot name the GraphQL type for Record<"a" | "b", User>: its type argument "a" | "b" has no name. Declare a named type for the argument and pass that instead.',
    },
  },
  {
    label: 'generic resolver class',
    resolvers: [GenericResolver],
    expected: {
      error:
        'Cannot name the GraphQL type for Page<T>: its type argument T is a type parameter that is not resolved to a concrete type. Pass a concrete named type instead.',
    },
  },
  {
    label: 'alias of a generic instantiation',
    resolvers: [AliasOfInstantiation],
    expected: `
type Query {
  f: UserPage!
}

type UserPage {
  items: [User!]!
  total: Float!
  pageCount: Float!
}

type User {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'Readonly utility type',
    resolvers: [ReadonlyUtility],
    expected: `
type Query {
  f: ReadonlyUser!
}

type ReadonlyUser {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'scalar passed through an alias of Promise',
    resolvers: [ScalarThroughPromiseAlias],
    expected: `
type Query {
  f: CentsValue!
}

type CentsValue {
  cents: Float!
}
`,
  },
  {
    label: 'inferred inline object return',
    resolvers: [InferredInlineObject],
    expected: `
type Query {
  f: FPayload!
}

type FPayload {
  user: User!
}

type User {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'conditional type that resolves differently for null and undefined',
    resolvers: [ConditionalOnNull],
    expected: {
      error:
        'GraphQL type name conflict: ChoiceStringOrNull names both Choice<string | null> (return-type-contract.test.ts) and Choice<string | undefined> (return-type-contract.test.ts)',
    },
  },
  {
    label: 'conditional type that resolves differently for a readonly array',
    resolvers: [ConditionalOnReadonly],
    expected: {
      error:
        'GraphQL type name conflict: MutabilityStringList names both Mutability<string[]> (return-type-contract.test.ts) and Mutability<readonly string[]> (return-type-contract.test.ts)',
    },
  },
  {
    label: 'object whose property type depends on null in the type argument',
    resolvers: [ConditionalProperty],
    expected: {
      error:
        'GraphQL type name conflict: NullabilityStringOrNull names both Nullability<string | null> (return-type-contract.test.ts) and Nullability<string | undefined> (return-type-contract.test.ts)',
    },
  },
  {
    label: 'arrays of same-named types from two modules as type arguments',
    resolvers: [SameNameArrayArguments],
    expected: {
      error:
        'GraphQL type name conflict: BoxUserList names two different types that are both written Box<User[]> (return-type-contract.test.ts). TypeScript treats them as two types: a type argument comes from another declaration of the same name, or the type is declared inside a generic function or class and is instantiated with different types. Rename one of the types they refer to, or declare the type at module level and pass the type as a type argument.',
    },
  },
  {
    label: 'alias declared in a generic function, used over one type',
    resolvers: [LocalAliasOnce],
    expected: `
type Query {
  f: Flags!
}

type Flags {
  id: Boolean!
  name: Boolean!
}
`,
  },
  {
    label: 'alias declared in a generic function, used over two types',
    resolvers: [LocalAliasTwice],
    expected: {
      error:
        'GraphQL type name conflict: Flags names two different types that are both written Flags (return-type-contract.test.ts). TypeScript treats them as two types: a type argument comes from another declaration of the same name, or the type is declared inside a generic function or class and is instantiated with different types. Rename one of the types they refer to, or declare the type at module level and pass the type as a type argument.',
    },
  },
  {
    label: 'alias declared in a generic function, used over two types with the same keys',
    resolvers: [LocalAliasSameKeys],
    expected: {
      error:
        'GraphQL type name conflict: Wrapped names two different types that are both written Wrapped (return-type-contract.test.ts). TypeScript treats them as two types: a type argument comes from another declaration of the same name, or the type is declared inside a generic function or class and is instantiated with different types. Rename one of the types they refer to, or declare the type at module level and pass the type as a type argument.',
    },
  },
  {
    label: 'recursive object type',
    resolvers: [RecursiveObject],
    expected: `
type Query {
  f: Category!
}

type Category {
  name: String!
  children: [Category!]!
}
`,
  },
  {
    label: 'list of a recursive object type',
    resolvers: [RecursiveObjectList],
    expected: `
type Query {
  f: [Category!]!
}

type Category {
  name: String!
  children: [Category!]!
}
`,
  },
  {
    label: 'type whose only field is a @ResolveField',
    resolvers: [ResolveFieldOnlyField],
    expected: `
type Query {
  f: Handle!
}

type Handle {
  label: String!
}
`,
  },
  {
    label: 'list of an object without a name that holds the list',
    resolvers: [UnnamedRecursiveObject],
    expected: {
      error:
        'GraphQL output type { value: string; children: ...[]; }[] at Query.f.children contains itself without end: it is a list of itself, an object type without a name that holds itself, or a generic type that passes a new type argument to itself and so is a new type at every level. Return a declared object type that refers back to itself instead.',
    },
  },
  {
    label: 'recursive generic type',
    resolvers: [RecursiveGeneric],
    expected: `
type Query {
  f: TreeNodeUser!
}

type TreeNodeUser {
  value: User!
  children: [TreeNodeUser!]!
}

type User {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'mutually recursive object types',
    resolvers: [MutuallyRecursiveObjects],
    expected: `
type Query {
  f: Author!
}

type Author {
  name: String!
  articles: [Article!]!
}

type Article {
  title: String!
  author: Author
}
`,
  },
  {
    label: 'Result of a Page of a deep chain of types',
    resolvers: [DeepChain],
    expected: `
type Query {
  f: ResultPagePurchaseAppError!
}

type FailureAppError {
  type: String!
  error: AppError!
}

type AppError {
  message: String!
}

type SuccessPagePurchase {
  type: String!
  value: PagePurchase!
}

type PagePurchase {
  items: [Purchase!]!
  total: Float!
}

type Purchase {
  lines: [Line!]!
}

type Line {
  product: Product!
}

type Product {
  vendor: Vendor!
}

type Vendor {
  address: Address!
}

type Address {
  city: AddressCity!
}

type AddressCity {
  name: String!
}

union ResultPagePurchaseAppError = FailureAppError | SuccessPagePurchase
# unions {"ResultPagePurchaseAppError":{"FailureAppError":["type","error"],"SuccessPagePurchase":["type","value"]}}
`,
  },
  {
    label: 'type reached through two paths at two levels',
    resolvers: [Diamond],
    expected: `
type Query {
  f: Top!
}

type Top {
  left: Mid!
  right: Mid!
}

type Mid {
  first: Low!
  second: Low!
}

type Low {
  value: String!
}
`,
  },
  {
    label: 'instantiations of a generic enum alias at the root',
    resolvers: [GenericEnumRoots],
    expected: `
type Query {
  on: FlagOn!
  off: FlagOff!
}

enum FlagOn {
  NONE
  ON
}

enum FlagOff {
  NONE
  OFF
}
`,
  },
  {
    label: 'generic that passes its type argument twice to itself',
    resolvers: [DoublingGeneric],
    expected: {
      error:
        'GraphQL output type Doubling<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Twice<Tw... at Query.f.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next contains itself without end: it is a list of itself, an object type without a name that holds itself, or a generic type that passes a new type argument to itself and so is a new type at every level. Return a declared object type that refers back to itself instead.',
    },
  },
  {
    label: 'generic that instantiates itself without end',
    resolvers: [UnboundedGeneric],
    expected: {
      error:
        'GraphQL output type Deep<string[][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][][]> at Query.f.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next.next contains itself without end: it is a list of itself, an object type without a name that holds itself, or a generic type that passes a new type argument to itself and so is a new type at every level. Return a declared object type that refers back to itself instead.',
    },
  },
  {
    label: 'scalar under a type-changing mapped type in an intersection',
    resolvers: [TypeChangingMappedIntersection],
    expected: `
type Query {
  f: Labels!
}

type Labels {
  total: String!
  lines: String
  extra: String!
}
`,
  },
  {
    label: 'scalar under a type-changing mapped type that an interface extends',
    resolvers: [TypeChangingMappedInterface],
    expected: `
type Query {
  f: LabelsInterface!
}

type LabelsInterface {
  extra: String!
  total: String!
  lines: String
}
`,
  },
  {
    label: 'return annotation that spells a Promise declared in the same file',
    resolvers: [DeclaredPromise],
    expected: `
type Query {
  f: PromiseCentsValue!
}

type PromiseCentsValue {
  payload: CentsValue!
}

type CentsValue {
  cents: Float!
}
`,
  },
  {
    label: 'scalar in the return annotation of an inherited method',
    resolvers: [InheritedScalar],
    expected: `
type Query {
  price: Cents!
}

scalar Cents
`,
  },
  {
    label: 'scalar as a nullable array element, in parentheses and in ReadonlyArray',
    resolvers: [ScalarInParentheses],
    expected: `
type Query {
  f: Ledger!
}

scalar Cents

type Ledger {
  entries: [Cents]!
  generic: [Cents]!
  paren: Cents!
}
`,
  },
  {
    label: 'scalar on a class getter',
    resolvers: [ScalarOnGetter],
    expected: `
type Query {
  f: Receipt!
}

scalar Cents

type Receipt {
  label: String!
  total: Cents!
}
`,
  },
  {
    label: 'scalar kept by Readonly and Partial',
    resolvers: [ScalarThroughMappedTypes],
    expected: `
type Query {
  readonly: ReadonlyInvoice!
  partial: PartialPriced!
}

scalar Cents

type ReadonlyInvoice {
  total: Cents!
  lines: [Cents!]
}

type PartialPriced {
  label: String
  amount: Cents
}
`,
  },
  {
    label: 'scalar on a class property and a constructor parameter property',
    resolvers: [ScalarOnClassProperties],
    expected: `
type Query {
  f: Tab!
}

scalar Cents

type Tab {
  closed: Cents!
  opened: Cents!
}
`,
  },
  {
    label: 'scalar kept by Required, Pick, Omit, an intersection and an interface extension',
    resolvers: [ScalarThroughKeptProperties],
    expected: `
type Query {
  f: KeptScalars!
}

scalar Cents

type KeptScalars {
  required: RequiredInvoice!
  picked: PickPricedAmount!
  omitted: OmitPricedLabel!
  intersected: KeptScalarsIntersected!
  extended: NotedBill!
}

type RequiredInvoice {
  total: Cents!
  lines: [Cents!]!
}

type PickPricedAmount {
  amount: Cents!
}

type OmitPricedLabel {
  amount: Cents!
}

type KeptScalarsIntersected {
  total: Cents!
  lines: [Cents!]
  at: String!
}

type NotedBill {
  memo: String!
  amount: Cents!
  note: String!
}
`,
  },
  {
    label: 'scalar on a property declared in two merged interface declarations',
    resolvers: [ScalarInMergedInterface],
    expected: `
type Query {
  f: Bill!
}

scalar Cents

type Bill {
  amount: Cents!
  note: String!
}
`,
  },
  {
    label: 'union member whose optional field identifies another member',
    resolvers: [OptionalFieldOverlap],
    expected: {
      error:
        'GraphQL union Figure cannot tell Disc from Tile: a value of Disc can have every field that identifies Tile (side). The runtime picks the member whose required fields are all own properties of the value, so give each member a required field that no other member declares.',
    },
  },
  {
    label: 'union of classes that differ only in accessors',
    resolvers: [SameShapedClasses],
    expected: {
      error:
        'GraphQL union Litter cannot tell Kitten from Puppy: a value of Kitten can have every field that identifies Puppy (name). The runtime picks the member whose required fields are all own properties of the value, so give each member a required field that no other member declares.',
    },
  },
  {
    label: 'union of classes with accessors and distinct fields',
    resolvers: [ClassesWithAccessors],
    expected: `
type Query {
  f: Sighting!
}

type Sparrow {
  wingspan: Float!
  song: String!
}

type Trout {
  fins: Float!
  splash: String!
}

union Sighting = Sparrow | Trout
# unions {"Sighting":{"Sparrow":["wingspan"],"Trout":["fins"]}}
`,
  },
  {
    label: 'union member identified by a field another member declares as a getter',
    resolvers: [AccessorDeclaredByAnotherMember],
    expected: {
      error:
        'GraphQL union Chorus cannot tell Sparrow from Singer: a value of Sparrow can have every field that identifies Singer (song). The runtime picks the member whose required fields are all own properties of the value, so give each member a required field that no other member declares.',
    },
  },
  {
    label: 'two inline returns whose enum literals normalize alike',
    resolvers: [QueryItemStatus, MutationItemStatus],
    expected: {
      error:
        'Duplicate GraphQL enum with incompatible values: ItemPayloadStatus holds "absent" | "in-stock" in one place and "absent" | "in_stock" in another',
    },
  },
  {
    label: 'enum list inside a generic',
    resolvers: [EnumListInGeneric],
    expected: `
type Query {
  f: EnumPageStock!
}

type EnumPageStock {
  items: [EnumPageStockItems!]!
}

enum EnumPageStockItems {
  ABSENT
  IN_STOCK
}
`,
  },
  {
    label: 'enum list returned by a @ResolveField',
    resolvers: [EnumFromFieldResolver],
    expected: `
type Query {
  f: User!
}

type User {
  id: String!
  name: String!
  stock: [Stock!]!
}

enum Stock {
  ABSENT
  IN_STOCK
}
`,
  },
  {
    label: 'enum literals that become one GraphQL value',
    resolvers: [EnumValueCollision],
    expected: {
      error: 'GraphQL enum CasedValue cannot hold both "Foo" and "foo": both become the value FOO',
    },
  },
  {
    label: 'list of lists of an enum',
    resolvers: [NestedEnumList],
    expected: {
      error:
        'GraphQL enum State at Query.f is nested in a list of lists, which the runtime does not convert. Return a single list of the enum.',
    },
  },
  {
    label: 'field name reserved by GraphQL',
    resolvers: [ReservedFieldName],
    expected: {
      error:
        'Generated GraphQL schema is not valid:\nName "__typename" must not begin with "__", which is reserved by GraphQL introspection.',
    },
  },
  {
    label: 'type whose only property is a unique symbol brand',
    resolvers: [OnlyBrandProperty],
    expected: {
      error:
        'GraphQL object type OnlyBrand at Query.f has no fields: OnlyBrand (return-type-contract.test.ts) declares no property that GraphQL can publish, and no @ResolveField adds one',
    },
  },
  {
    label: 'mutation without a query',
    resolvers: [MutationOnly],
    expected: {
      error: 'Generated GraphQL schema is not valid:\nQuery root type must be provided.',
    },
  },
  {
    label: '@ResolveField on Page<User> when the query returns its alias',
    resolvers: [AliasReturnedGenericParent],
    expected: {
      error:
        '@ResolveField() AliasReturnedGenericParent.pageCount: its parent Page<User> is the GraphQL type PageUser, which no query, mutation or field returns. Use the type an output field returns as the parent.',
    },
  },
  {
    label: '@ResolveField on Readonly<User> when the query returns User',
    resolvers: [MappedParentField],
    expected: {
      error:
        '@ResolveField() MappedParentField.upper: its parent Readonly<User> is the GraphQL type ReadonlyUser, which no query, mutation or field returns. Use the type an output field returns as the parent.',
    },
  },
  {
    label: '@ResolveField on a type no field returns',
    resolvers: [UnreturnedParentField],
    expected: {
      error:
        '@ResolveField() UnreturnedParentField.extra: its parent Post is the GraphQL type Post, which no query, mutation or field returns. Use the type an output field returns as the parent.',
    },
  },
  {
    label: '@ResolveField returning an inferred inline object',
    resolvers: [InferredFieldObject],
    expected: `
type Query {
  f: User!
}

type User {
  id: String!
  name: String!
  profile: UserProfile!
}

type UserProfile {
  name: String!
}
`,
  },
  {
    label: '@ResolveField on a type another @ResolveField returns',
    resolvers: [ChainedFields],
    expected: `
type Query {
  f: User!
}

type User {
  id: String!
  name: String!
  latest: Post!
}

type Post {
  id: String!
  title: String!
  words: Float!
}
`,
  },
  {
    label: 'nullable array type arguments, aliased and inline',
    resolvers: [NullableArrayAlias],
    expected: `
type Query {
  aliased: BoxUserListOrNull!
  inline: BoxUserListOrNull!
  plain: BoxUserList!
}

type BoxUserListOrNull {
  value: [User!]
}

type User {
  id: String!
  name: String!
}

type BoxUserList {
  value: [User!]!
}
`,
  },
  {
    label: 'alias of a nullable union alias, one and two levels',
    resolvers: [TwoLevelNullableAlias],
    expected: `
type Query {
  one: Pet
  two: OptionalNullablePet
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union Pet = Cat | Dog

union OptionalNullablePet = Cat | Dog
# unions {"Pet":{"Cat":["meow"],"Dog":["bark"]},"OptionalNullablePet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'nested Pick with several keys',
    resolvers: [NestedMultiKeyPick],
    expected: {
      error:
        'Cannot name the GraphQL type for Pick<Account, "email" | "plan">: its type argument "email" | "plan" has no name. Declare a named type for the argument and pass that instead.',
    },
  },
  {
    label: 'nested Omit with several keys',
    resolvers: [NestedMultiKeyOmit],
    expected: {
      error:
        'Cannot name the GraphQL type for Omit<Account, "email" | "plan">: its type argument "email" | "plan" has no name. Declare a named type for the argument and pass that instead.',
    },
  },
  {
    label: 'alias of a nested Pick with several keys',
    resolvers: [AliasedMultiKeyPick],
    expected: `
type Query {
  f: ContactHolder!
}

type ContactHolder {
  contact: AccountContact!
}

type AccountContact {
  email: String!
  plan: String!
}
`,
  },
  {
    label: 'Pick with several keys as the return type',
    resolvers: [RootMultiKeyPick],
    expected: {
      error:
        'RootMultiKeyPick.f: must return Pick<Model, \'id\'>, an array of it, or a nullable form; got Pick<Account, "email" | "plan">',
    },
  },
  {
    label: 'Pick with one key',
    resolvers: [SingleKeyPick],
    expected: {
      error:
        'SingleKeyPick.f: must return Pick<Model, \'id\'>, an array of it, or a nullable form; got Pick<Account, "email">',
    },
  },
  {
    label: 'generic resolver class returning its type parameter',
    resolvers: [GenericClassReturn],
    expected: {
      error:
        'GraphQL output type at Query.f is the type parameter T, which is not resolved to a concrete type. Return a concrete type instead.',
    },
  },
  {
    label: 'generic method returning its type parameter',
    resolvers: [GenericMethodReturn],
    expected: {
      error:
        'GraphQL output type at Query.f is the type parameter T, which is not resolved to a concrete type. Return a concrete type instead.',
    },
  },
  {
    label: 'generic method passing its type parameter as a type argument',
    resolvers: [GenericMethodTypeArgument],
    expected: {
      error:
        'Cannot name the GraphQL type for Page<T>: its type argument T is a type parameter that is not resolved to a concrete type. Pass a concrete named type instead.',
    },
  },
  {
    label: 'nullable union alias with an optional property, | undefined and a Promise',
    resolvers: [OptionalNullableUnionAlias],
    expected: `
type Query {
  holder: MaybePetHolder!
  direct: MaybePet
  promised: MaybePet
}

type MaybePetHolder {
  pet: MaybePet
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union MaybePet = Cat | Dog
# unions {"MaybePet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'alias of a nullable union alias with | undefined',
    resolvers: [OptionalTwoLevelNullableAlias],
    expected: `
type Query {
  f: Pet
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union Pet = Cat | Dog
# unions {"Pet":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'mutually recursive local types of a generic function, entered from either type',
    resolvers: [LocalChainFirst, LocalKnotFirst],
    expected: `
type Query {
  chain: Chain!
  knot: Knot!
}

type Chain {
  knot: Knot!
}

type Knot {
  chain: Chain
  value: User!
}

type User {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'mutually recursive local types of a generic function over two types',
    resolvers: [LocalKnotFirst, LocalChainAfterKnot],
    expected: {
      error:
        'GraphQL type name conflict: Chain names two different types that are both written Chain (return-type-contract.test.ts). TypeScript treats them as two types: a type argument comes from another declaration of the same name, or the type is declared inside a generic function or class and is instantiated with different types. Rename one of the types they refer to, or declare the type at module level and pass the type as a type argument.',
    },
  },
  {
    label: 'members of two enums of one name as type arguments',
    resolvers: [SameNamedEnumMembers],
    expected: {
      error:
        'GraphQL type name conflict: LevelingLow names two different types that are both written Leveling<Level.Low> (return-type-contract.test.ts). TypeScript treats them as two types: a type argument comes from another declaration of the same name, or the type is declared inside a generic function or class and is instantiated with different types. Rename one of the types they refer to, or declare the type at module level and pass the type as a type argument.',
    },
  },
  {
    label: 'local type of a generic function with an optional and a required property',
    resolvers: [LocalTypeOptionality],
    expected: {
      error:
        'GraphQL type name conflict: Kept names two different types that are both written Kept (return-type-contract.test.ts). TypeScript treats them as two types: a type argument comes from another declaration of the same name, or the type is declared inside a generic function or class and is instantiated with different types. Rename one of the types they refer to, or declare the type at module level and pass the type as a type argument.',
    },
  },
  {
    label: 'a type next to an unpublished type that expands without end',
    resolvers: [UnboundedSibling],
    expected: `
type Query {
  f: Sheet!
}

type Sheet {
  cover: Cover!
  owner: User!
}

type Cover {
  title: String!
}

type User {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'a list of itself',
    resolvers: [ListOfItself],
    expected: {
      error:
        'GraphQL output type Matrix at Query.f.cells contains itself without end: it is a list of itself, an object type without a name that holds itself, or a generic type that passes a new type argument to itself and so is a new type at every level. Return a declared object type that refers back to itself instead.',
    },
  },
  {
    label: 'a list of itself as a type argument',
    resolvers: [ListOfItselfArgument],
    expected: {
      error:
        'GraphQL output type Matrix at Query.f.value contains itself without end: it is a list of itself, an object type without a name that holds itself, or a generic type that passes a new type argument to itself and so is a new type at every level. Return a declared object type that refers back to itself instead.',
    },
  },
  {
    label: 'a type named Subscription',
    resolvers: [RootNamedType],
    expected: {
      error:
        'GraphQL type name conflict: Subscription (return-type-contract.test.ts) cannot be published as Subscription. GraphQL reserves Query, Mutation and Subscription for the root operation types. Rename the type, or declare an interface of another name that extends it (interface Other extends Subscription {}) and return that.',
    },
  },
  {
    label: 'an alias of a type named Subscription',
    resolvers: [RootNamedTypeAlias],
    expected: {
      error:
        'GraphQL type name conflict: Subscription (return-type-contract.test.ts) cannot be published as Subscription. GraphQL reserves Query, Mutation and Subscription for the root operation types. Rename the type, or declare an interface of another name that extends it (interface Other extends Subscription {}) and return that.',
    },
  },
  {
    label: 'an interface extending a type named Subscription',
    resolvers: [RootNamedTypeExtended],
    expected: `
type Query {
  f: ExtendedPlan!
}

type ExtendedPlan {
  id: String!
}
`,
  },
];

describe('return type to SDL contract', () => {
  it.each(schemaRows)('$label', async ({ resolvers, expected }) => {
    expect(await observeSchema(resolvers)).toEqual(expected);
  });
});

const resultSelection = `{
  f {
    __typename
    ... on SuccessUser { value { name } }
    ... on FailureAppError { error { message } }
  }
}`;

const unionMemberSelection = '{ f { __typename ... on Cat { meow } } }';
const optionalFieldSelection = '{ f { __typename ... on Circle { radius label } } }';
const memberFieldSelection = '{ f { __typename ... on Circle { radius area } } }';
const scalarSelection = '{ direct { total } barrel { fee } }';
const booleanSelection = '{ plain { value } nullable { value } }';
const enumSelection = '{ root holder { level } }';

const recursiveSelection = '{ f { name children { name children { name } } } }';
const mutualSelection = '{ f { name articles { title author { name } } } }';
const deepSelection = `{
  f {
    ... on SuccessPagePurchase { value { items { lines { product { vendor { address { city { name } } } } } } } }
  }
}`;
const labelsSelection = '{ f { total extra } }';
const declaredPromiseSelection = '{ f { payload { cents } } }';
const inheritedScalarSelection = '{ price }';
const ledgerSelection = '{ f { entries generic paren } }';
const getterSelection = '{ f { label total } }';
const mappedScalarSelection = '{ readonly { total } partial { amount } }';
const billSelection = '{ f { amount note } }';
const tabSelection = '{ f { opened closed } }';
const keptScalarSelection =
  '{ f { required { total lines } picked { amount } omitted { amount } intersected { total } extended { amount } } }';
const sightingSelection = '{ f { __typename ... on Sparrow { wingspan song } } }';
const itemStatusSelection = '{ item { status } }';
const enumListSelection = '{ f { items } }';
const fieldEnumSelection = '{ f { stock } }';
const recursiveGenericSelection =
  '{ f { value { name } children { value { name } children { value { id } } } } }';
const fieldObjectSelection = '{ f { profile { name } } }';
const chainedSelection = '{ f { latest { title words } } }';
const refundSelection = '{ f { amount } }';
const mutationSelection = 'mutation { rename { name } }';
const nullableAliasSelection =
  '{ direct { __typename } promised { __typename ... on Cat { meow } } }';
type ExecutionRow = {
  readonly label: string;
  readonly resolvers: Resolvers;
  readonly query: string;
  readonly expected: unknown;
};

const executionRows: readonly ExecutionRow[] = [
  {
    label: 'a success',
    resolvers: [DirectResult],
    query: resultSelection,
    expected: { data: { f: { __typename: 'SuccessUser', value: { name: 'Ada' } } } },
  },
  {
    label: 'a failure',
    resolvers: [FailingResult],
    query: resultSelection,
    expected: { data: { f: { __typename: 'FailureAppError', error: { message: 'boom' } } } },
  },
  {
    label: 'a nullable Result returning null',
    resolvers: [NullableResult],
    query: resultSelection,
    expected: { data: { f: null } },
  },
  {
    label: 'an alias of Promise<Result<T, E>>',
    resolvers: [PromiseAliasResult],
    query: resultSelection,
    expected: { data: { f: { __typename: 'SuccessUser', value: { name: 'Ada' } } } },
  },
  {
    label: 'a union member',
    resolvers: [DirectUnion],
    query: unionMemberSelection,
    expected: { data: { f: { __typename: 'Cat', meow: 'meow' } } },
  },
  {
    label: 'a union member that omits its optional field',
    resolvers: [OptionalFieldUnionMember],
    query: optionalFieldSelection,
    expected: { data: { f: { __typename: 'Circle', radius: 1, label: null } } },
  },
  {
    label: 'a union member that has a @ResolveField',
    resolvers: [FieldOnUnionMember],
    query: memberFieldSelection,
    expected: { data: { f: { __typename: 'Circle', radius: 1, area: 3 } } },
  },
  {
    label: 'a scalar imported through a barrel',
    resolvers: [ScalarThroughBarrel],
    query: scalarSelection,
    expected: { data: { direct: { total: 1299 }, barrel: { fee: 500 } } },
  },
  {
    label: 'a nullable boolean type argument',
    resolvers: [BooleanTypeArgument],
    query: booleanSelection,
    expected: { data: { plain: { value: true }, nullable: { value: null } } },
  },
  {
    label: 'a TypeScript enum',
    resolvers: [TsEnum],
    query: enumSelection,
    expected: { data: { root: 'LOW', holder: { level: 'HIGH' } } },
  },
  {
    label: 'a recursive object type',
    resolvers: [RecursiveObject],
    query: recursiveSelection,
    expected: { data: { f: { name: 'Furniture', children: [{ name: 'Chairs', children: [] }] } } },
  },
  {
    label: 'mutually recursive object types',
    resolvers: [MutuallyRecursiveObjects],
    query: mutualSelection,
    expected: { data: { f: { name: 'Ada', articles: [{ title: 'Notes', author: null }] } } },
  },
  {
    label: 'a deep chain of types inside a Result',
    resolvers: [DeepChain],
    query: deepSelection,
    expected: {
      data: {
        f: {
          value: {
            items: [{ lines: [{ product: { vendor: { address: { city: { name: 'Kyoto' } } } } }] }],
          },
        },
      },
    },
  },
  {
    label: 'a type-changing mapped type over a scalar property',
    resolvers: [TypeChangingMappedIntersection],
    query: labelsSelection,
    expected: { data: { f: { total: 'twelve', extra: 'extra' } } },
  },
  {
    label: 'an interface extending a type-changing mapped type',
    resolvers: [TypeChangingMappedInterface],
    query: labelsSelection,
    expected: { data: { f: { total: 'twelve', extra: 'extra' } } },
  },
  {
    label: 'a Promise declared in the same file',
    resolvers: [DeclaredPromise],
    query: declaredPromiseSelection,
    expected: { data: { f: { payload: { cents: 1299 } } } },
  },
  {
    label: 'a scalar returned by an inherited method',
    resolvers: [InheritedScalar],
    query: inheritedScalarSelection,
    expected: { data: { price: 1299 } },
  },
  {
    label: 'scalars as nullable array elements',
    resolvers: [ScalarInParentheses],
    query: ledgerSelection,
    expected: { data: { f: { entries: [1, null], generic: [null, 2], paren: 3 } } },
  },
  {
    label: 'a scalar on a class getter',
    resolvers: [ScalarOnGetter],
    query: getterSelection,
    expected: { data: { f: { label: 'lunch', total: 500 } } },
  },
  {
    label: 'scalars kept by Readonly and Partial',
    resolvers: [ScalarThroughMappedTypes],
    query: mappedScalarSelection,
    expected: { data: { readonly: { total: 1299 }, partial: { amount: 500 } } },
  },
  {
    label: 'scalars on a class property and a constructor parameter property',
    resolvers: [ScalarOnClassProperties],
    query: tabSelection,
    expected: { data: { f: { opened: 1, closed: 2 } } },
  },
  {
    label: 'scalars kept by Required, Pick, Omit, an intersection and an interface extension',
    resolvers: [ScalarThroughKeptProperties],
    query: keptScalarSelection,
    expected: {
      data: {
        f: {
          required: { total: 1, lines: [1] },
          picked: { amount: 1 },
          omitted: { amount: 1 },
          intersected: { total: 1 },
          extended: { amount: 1 },
        },
      },
    },
  },
  {
    label: 'a scalar on a merged interface property',
    resolvers: [ScalarInMergedInterface],
    query: billSelection,
    expected: { data: { f: { amount: 700, note: 'paid' } } },
  },
  {
    label: 'a scalar behind an alias of a nullable scalar',
    resolvers: [NullableScalarAlias],
    query: refundSelection,
    expected: { data: { f: { amount: null } } },
  },
  {
    label: 'a class instance in a union of classes with accessors',
    resolvers: [ClassesWithAccessors],
    query: sightingSelection,
    expected: { data: { f: { __typename: 'Sparrow', wingspan: 20, song: 'chirp' } } },
  },
  {
    label: 'inline returns whose enum literals normalize alike',
    resolvers: [QueryItemStatus, MutationItemStatus],
    query: itemStatusSelection,
    expected: {
      error:
        'Duplicate GraphQL enum with incompatible values: ItemPayloadStatus holds "absent" | "in-stock" in one place and "absent" | "in_stock" in another',
    },
  },
  {
    label: 'an enum list inside a generic',
    resolvers: [EnumListInGeneric],
    query: enumListSelection,
    expected: { data: { f: { items: ['IN_STOCK', 'ABSENT'] } } },
  },
  {
    label: 'an enum list returned by a @ResolveField',
    resolvers: [EnumFromFieldResolver],
    query: fieldEnumSelection,
    expected: { data: { f: { stock: ['IN_STOCK', 'ABSENT'] } } },
  },
  {
    label: 'a recursive generic type',
    resolvers: [RecursiveGeneric],
    query: recursiveGenericSelection,
    expected: {
      data: { f: { value: { name: 'Ada' }, children: [{ value: { name: 'Ada' }, children: [] }] } },
    },
  },
  {
    label: 'a @ResolveField returning an inferred inline object',
    resolvers: [InferredFieldObject],
    query: fieldObjectSelection,
    expected: { data: { f: { profile: { name: '1' } } } },
  },
  {
    label: 'a @ResolveField on a type another @ResolveField returns',
    resolvers: [ChainedFields],
    query: chainedSelection,
    expected: { data: { f: { latest: { title: 'Hello', words: 1 } } } },
  },
  {
    label: 'a mutation without a query',
    resolvers: [MutationOnly],
    query: mutationSelection,
    expected: {
      error: 'Generated GraphQL schema is not valid:\nQuery root type must be provided.',
    },
  },
  {
    label: 'a nullable union alias with | undefined',
    resolvers: [OptionalNullableUnionAlias],
    query: nullableAliasSelection,
    expected: { data: { direct: null, promised: { __typename: 'Cat', meow: 'meow' } } },
  },
];

describe('return type contract through the generated runtime', () => {
  it.each(executionRows)('resolves $label', async ({ resolvers, query, expected }) => {
    expect(await observeExecution(resolvers, query)).toEqual(expected);
  });
});
