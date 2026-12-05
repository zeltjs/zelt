import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { executeGraphqlRequest } from './graphql-runtime.lib';
import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
import type { GqlOutput } from './index';
import { Mutation, Query, ResolveField, Resolver } from './index';
import type { Shipping } from './test/fixtures/return-type-barrel-import.types';
import { DeclaredPromise } from './test/fixtures/return-type-declared-promise';
import type {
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
  f: Result!
}

type Success {
  type: String!
  value: SuccessValue!
}

type SuccessValue {
  id: String!
  name: String!
}

type Failure {
  type: String!
  error: FailureError!
}

type FailureError {
  message: String!
}

union Result = Success | Failure
# unions {"Result":{"Success":["type","value"],"Failure":["type","error"]}}
`,
  },
  {
    label: 'Promise<Result<User, AppError>> (defect: build error)',
    resolvers: [PromisedResult],
    expected: {
      error: 'GraphQL output union support is limited to nullable values and string enums',
    },
  },
  {
    label: 'alias of Promise<Result<T, E>> (defect: build error)',
    resolvers: [PromiseAliasResult],
    expected: { error: 'Unsupported GraphQL unknown output type' },
  },
  {
    label: 'alias renaming a Result (defect: build error)',
    resolvers: [RenamedResult],
    expected: {
      error: 'GraphQL output union support is limited to nullable values and string enums',
    },
  },
  {
    label: 'alias of an alias of a Result (defect: build error)',
    resolvers: [TwiceRenamedResult],
    expected: {
      error: 'GraphQL output union support is limited to nullable values and string enums',
    },
  },
  {
    label: 'Promise<Cat | Dog> behind an alias (defect: build error)',
    resolvers: [PromisedUnion],
    expected: {
      error: 'GraphQL output union support is limited to nullable values and string enums',
    },
  },
  {
    label: 'two instantiations of Result (defect: fields merged)',
    resolvers: [TwoResults],
    expected: `
type Query {
  a: Result!
  b: Result!
}

type Success {
  type: String!
  value: SuccessValue!
}

type SuccessValue {
  id: String!
  name: String!
  title: String!
}

type Failure {
  type: String!
  error: FailureError!
}

type FailureError {
  message: String!
}

union Result = Success | Failure
# unions {"Result":{"Success":["type","value"],"Failure":["type","error"]}}
`,
  },
  {
    label: 'Result | null (defect: garbage union)',
    resolvers: [NullableResult],
    expected: `
type Query {
  f: ResultUserAppErrorNull
}

type Result {
  type: String!
  value: ResultValue!
}

type ResultValue {
  id: String!
  name: String!
}

union ResultUserAppErrorNull = Result
# unions {"ResultUserAppErrorNull":{"Result":["type","value"]}}
`,
  },
  {
    label: 'Page<User>',
    resolvers: [OnePage],
    expected: `
type Query {
  f: Page!
}

type Page {
  items: [PageItems!]!
  total: Float!
}

type PageItems {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'two instantiations of Page (defect: fields merged)',
    resolvers: [TwoPages],
    expected: `
type Query {
  a: Page!
  b: Page!
}

type Page {
  items: [PageItems!]!
  total: Float!
}

type PageItems {
  id: String!
  name: String!
  title: String!
}
`,
  },
  {
    label: 'array of Result',
    resolvers: [ResultList],
    expected: `
type Query {
  f: [Result!]!
}

type Success {
  type: String!
  value: SuccessValue!
}

type SuccessValue {
  id: String!
  name: String!
}

type Failure {
  type: String!
  error: FailureError!
}

type FailureError {
  message: String!
}

union Result = Success | Failure
# unions {"Result":{"Success":["type","value"],"Failure":["type","error"]}}
`,
  },
  {
    label: 'un-annotated return inferring an anonymous union',
    resolvers: [InferredAnonymousUnion],
    expected: {
      error: 'GraphQL output union support is limited to nullable values and string enums',
    },
  },
  {
    label: 'un-annotated return inferring a named union (defect: build error)',
    resolvers: [InferredNamedUnion],
    expected: {
      error: 'GraphQL output union support is limited to nullable values and string enums',
    },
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
  result: Result!
}

type Success {
  type: String!
  value: SuccessValue!
}

type SuccessValue {
  id: String!
  name: String!
}

type Failure {
  type: String!
  error: FailureError!
}

type FailureError {
  message: String!
}

union Result = Success | Failure
# unions {"Result":{"Success":["type","value"],"Failure":["type","error"]}}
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
    label: 'Promise<Pet | null> (defect: build error)',
    resolvers: [PromisedNullableUnion],
    expected: {
      error: 'GraphQL output union support is limited to nullable values and string enums',
    },
  },
  {
    label: 'Result<string, E>',
    resolvers: [ResultOfString],
    expected: `
type Query {
  f: Result!
}

type Success {
  type: String!
  value: String!
}

type Failure {
  type: String!
  error: FailureError!
}

type FailureError {
  message: String!
}

union Result = Success | Failure
# unions {"Result":{"Success":["type","value"],"Failure":["type","error"]}}
`,
  },
  {
    label: 'Result<User[], E>',
    resolvers: [ResultOfList],
    expected: `
type Query {
  f: Result!
}

type Success {
  type: String!
  value: [SuccessValue!]!
}

type SuccessValue {
  id: String!
  name: String!
}

type Failure {
  type: String!
  error: FailureError!
}

type FailureError {
  message: String!
}

union Result = Success | Failure
# unions {"Result":{"Success":["type","value"],"Failure":["type","error"]}}
`,
  },
  {
    label: 'Result<Pet, E> (defect: build error)',
    resolvers: [ResultOfUnion],
    expected: {
      error: 'GraphQL output union support is limited to nullable values and string enums',
    },
  },
  {
    label: 'Result<User | null, E>',
    resolvers: [ResultOfNullable],
    expected: `
type Query {
  f: Result!
}

type Success {
  type: String!
  value: SuccessValue
}

type SuccessValue {
  id: String!
  name: String!
}

type Failure {
  type: String!
  error: FailureError!
}

type FailureError {
  message: String!
}

union Result = Success | Failure
# unions {"Result":{"Success":["type","value"],"Failure":["type","error"]}}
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
  user: OwnerUser!
  posts: [OwnerPosts!]!
  inline: OwnerInline!
  maybe: OwnerMaybe
  pet: Pet!
}

type OwnerUser {
  id: String!
  name: String!
}

type OwnerPosts {
  id: String!
  title: String!
}

type OwnerInline {
  a: String!
}

type OwnerMaybe {
  id: String!
  name: String!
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
  i: HasInterfaceI!
}

type HasInterfaceI {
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
  user: FPayloadUser!
}

type FPayloadUser {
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
  user: OwnerUser!
  posts: [OwnerPosts!]!
  inline: OwnerInline!
  maybe: OwnerMaybe
  pet: Pet!
}

type OwnerUser {
  id: String!
  name: String!
}

type OwnerPosts {
  id: String!
  title: String!
}

type OwnerInline {
  a: String!
}

type OwnerMaybe {
  id: String!
  name: String!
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
    label: 'union members told apart only by a literal type (defect: members collapsed)',
    resolvers: [IndistinguishableUnionMembers],
    expected: `
type Query {
  f: Entry!
}

type Item {
  kind: String!
  payload: ItemPayload!
}

type ItemPayload {
  amount: Float!
}

union Entry = Item | Item
# unions {"Entry":{"Item":["kind","payload"]}}
`,
  },
  {
    label: 'inline anonymous union',
    resolvers: [InlineUnion],
    expected: `
type Query {
  f: CatDog!
}

type Cat {
  meow: String!
}

type Dog {
  bark: String!
}

union CatDog = Cat | Dog
# unions {"CatDog":{"Cat":["meow"],"Dog":["bark"]}}
`,
  },
  {
    label: 'Result | Pet | null (defect: garbage union)',
    resolvers: [MixedNullableUnion],
    expected: `
type Query {
  f: ResultUserAppErrorPetNull
}

type Result {
  type: String!
  value: ResultValue!
}

type ResultValue {
  id: String!
  name: String!
}

type Pet {
  type: String!
  error: PetError!
}

type PetError {
  message: String!
}

union ResultUserAppErrorPetNull = Result | Pet
# unions {"ResultUserAppErrorPetNull":{"Result":["type","value"],"Pet":["type","error"]}}
`,
  },
  {
    label: 'anonymous type argument',
    resolvers: [AnonymousTypeArgument],
    expected: `
type Query {
  f: Page!
}

type Page {
  items: [PageItems!]!
  total: Float!
}

type PageItems {
  id: String!
}
`,
  },
  {
    label: 'different instantiations concatenating to one name (defect: fields merged)',
    resolvers: [ConcatenatedNameCollision],
    expected: `
type Query {
  a: Pair!
  b: Pair!
}

type Pair {
  left: PairLeft!
  right: PairRight!
}

type PairLeft {
  a: String!
  ab: String!
}

type PairRight {
  bc: String!
  c: String!
}
`,
  },
  {
    label: 'same type name in two modules (defect: fields merged)',
    resolvers: [SameNameTwoModules],
    expected: `
type Query {
  a: User!
  b: User!
}

type User {
  id: String!
  name: String!
  email: String!
}
`,
  },
  {
    label: 'same generic type name in two modules (defect: fields merged)',
    resolvers: [SameGenericNameTwoModules],
    expected: `
type Query {
  a: Page!
  b: Page!
}

type Page {
  items: [PageItems!]!
  total: Float!
  nodes: [PageNodes!]!
}

type PageItems {
  id: String!
  title: String!
}

type PageNodes {
  id: String!
  title: String!
}
`,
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
    label: 'recursive union (defect: build error)',
    resolvers: [Recursive],
    expected: { error: 'Unsupported GraphQL unknown output type' },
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
  inherited: InheritedPayload!
}

type InheritedPayload {
  id: String!
  name: String!
}
`,
  },
  {
    label:
      'scalar property declared in another module with an aliased import (defect: scalar lost)',
    resolvers: [ScalarInOtherModule],
    expected: `
type Query {
  f: Priced!
}

type Priced {
  label: String!
  amount: PricedAmount!
}

type PricedAmount {
  cents: Float!
}
`,
  },
  {
    label: 'scalar passed as a type argument',
    resolvers: [ScalarTypeArgument],
    expected: `
type Query {
  f: Result!
}

type Success {
  type: String!
  value: SuccessValue!
}

type SuccessValue {
  cents: Float!
}

type Failure {
  type: String!
  error: FailureError!
}

type FailureError {
  message: String!
}

union Result = Success | Failure
# unions {"Result":{"Success":["type","value"],"Failure":["type","error"]}}
`,
  },
  {
    label: 'scalar in the return annotation behind Promise, array and null (defect: scalar lost)',
    resolvers: [ScalarInAnnotation],
    expected: `
type Query {
  f: [CentsValue!]
}

type CentsValue {
  cents: Float!
}
`,
  },
  {
    label: 'scalar behind a type alias (defect: scalar lost in the optional list)',
    resolvers: [ScalarAlias],
    expected: `
type Query {
  f: Invoice!
}

scalar Cents

type Invoice {
  total: Cents!
  lines: [InvoiceLines!]
}

type InvoiceLines {
  cents: Float!
}
`,
  },
  {
    label: '@ResolveField on a generic parent',
    resolvers: [GenericParentField],
    expected: `
type Query {
  f: Page!
}

type Page {
  items: [PageItems!]!
  total: Float!
  pageCount: Float!
}

type PageItems {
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
  f: IBox!
}

type IBox {
  boxed: IBoxBoxed!
}

type IBoxBoxed {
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
  f: CBox!
}

type CBox {
  boxed: CBoxBoxed!
}

type CBoxBoxed {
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
  nullable: NullablePayload
  aliasedNullable: MaybeState
}

enum State {
  ACTIVE
  DISABLED
}

enum NullablePayload {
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
  f: Partial!
}

type Partial {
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
    label: 'scalar behind an alias of a nullable scalar (defect: scalar lost)',
    resolvers: [NullableScalarAlias],
    expected: `
type Query {
  f: Refund!
}

type Refund {
  amount: RefundAmount
}

type RefundAmount {
  cents: Float!
}
`,
  },
  {
    label: 'string literal union as a type argument',
    resolvers: [EnumTypeArgument],
    expected: `
type Query {
  f: Page!
}

type Page {
  items: [PageItems!]!
  total: Float!
}

enum PageItems {
  ACTIVE
  DISABLED
}
`,
  },
  {
    label: 'nullable boolean property (defect: build error)',
    resolvers: [NullableBoolean],
    expected: {
      error: 'GraphQL output union support is limited to nullable values and string enums',
    },
  },
  {
    label: '@ResolveField on a nested type named after its path',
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
  f: Item!
}

type Item {
  kind: String!
  payload: ItemPayload!
}

type ItemPayload {
  amount: Float!
}
`,
  },
  {
    label:
      'union member whose required fields are a subset of another (defect: ambiguous at runtime)',
    resolvers: [SubsetUnionMember],
    expected: `
type Query {
  f: Doc!
}

type Summary {
  id: String!
}

type Detail {
  id: String!
  body: String!
}

union Doc = Summary | Detail
# unions {"Doc":{"Summary":["id"],"Detail":["id","body"]}}
`,
  },
  {
    label: 'union members that differ only in optional fields (defect: unresolvable at runtime)',
    resolvers: [OptionalOnlyUnionMembers],
    expected: `
type Query {
  f: Contact!
}

type ByEmail {
  id: String!
  email: String
}

type ByPhone {
  id: String!
  phone: String
}

union Contact = ByEmail | ByPhone
# unions {"Contact":{"ByEmail":["id","email"],"ByPhone":["id","phone"]}}
`,
  },
  {
    label: 'union member with an optional field (defect: unresolvable at runtime)',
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
# unions {"Shape":{"Circle":["radius","label"],"Square":["side"]}}
`,
  },
  {
    label: '@ResolveField on a union member (defect: unresolvable at runtime)',
    resolvers: [FieldOnUnionMember],
    expected: `
type Query {
  f: Shape!
}

type Circle {
  area: Float!
  radius: Float!
  label: String
}

type Square {
  side: Float!
}

union Shape = Circle | Square
# unions {"Shape":{"Circle":["area","radius","label"],"Square":["side"]}}
`,
  },
  {
    label: '@ResolveField with a union parent (defect: field added to one member)',
    resolvers: [UnionParentField],
    expected: `
type Query {
  f: Pet!
}

type Cat {
  meow: String!
  sound: String!
}

type Dog {
  bark: String!
}

union Pet = Cat | Dog
# unions {"Pet":{"Cat":["meow"],"Dog":["bark"]}}
`,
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
    label: 'two inline returns sharing a path name with different shapes (defect: fields merged)',
    resolvers: [QueryItemSku, MutationItemQty],
    expected: `
type Query {
  item: ItemPayload!
}

type Mutation {
  item: ItemPayload!
}

type ItemPayload {
  sku: String!
  qty: Float!
}
`,
  },
  {
    label: 'two nested inline objects sharing a path name with different shapes',
    resolvers: [NestedInlinePathCollision],
    expected: `
type Query {
  f: Basket!
}

type Basket {
  order: BasketOrder!
  item: BasketItem!
}

type BasketOrder {
  itemDetails: BasketOrderItemDetails!
}

type BasketOrderItemDetails {
  sku: String!
}

type BasketItem {
  details: BasketItemDetails!
}

type BasketItemDetails {
  qty: Float!
}
`,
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
  user: OwnerUser!
  posts: [OwnerPosts!]!
  inline: OwnerInline!
  maybe: OwnerMaybe
  pet: Pet!
}

type OwnerUser {
  id: String!
  name: String!
}

type OwnerPosts {
  id: String!
  title: String!
}

type OwnerInline {
  a: String!
}

type OwnerMaybe {
  id: String!
  name: String!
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
  lines: [InvoiceLines!]
}

type InvoiceLines {
  cents: Float!
}

type Shipping {
  fee: Cents!
}
`,
  },
  {
    label: 'two scalars with one GraphQL name',
    resolvers: [ScalarNameCollision],
    expected: { error: 'Duplicate GraphQL scalar with incompatible refs: Cents' },
  },
  {
    label: 'boolean and nullable boolean type arguments (defect: build error)',
    resolvers: [BooleanTypeArgument],
    expected: {
      error: 'GraphQL output union support is limited to nullable values and string enums',
    },
  },
  {
    label: 'TypeScript enum (defect: root named after a member)',
    resolvers: [TsEnum],
    expected: `
type Query {
  root: Low!
  holder: Leveled!
}

type Leveled {
  level: LeveledLevel!
}

enum Low {
  LOW
  HIGH
}

enum LeveledLevel {
  LOW
  HIGH
}
`,
  },
  {
    label: 'alias of a nullable string literal union alias',
    resolvers: [NullableEnumAlias],
    expected: `
type Query {
  f: MaybeActive
}

enum MaybeActive {
  ACTIVE
  DISABLED
}
`,
  },
  {
    label: 'Record type argument',
    resolvers: [RecordTypeArgument],
    expected: `
type Query {
  f: Record!
}

type Record {
  a: RecordA!
  b: RecordB!
}

type RecordA {
  id: String!
  name: String!
}

type RecordB {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'generic resolver class',
    resolvers: [GenericResolver],
    expected: `
type Query {
  f: Page!
}

type Page {
  items: [PageItems!]!
  total: Float!
}

type PageItems {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'alias of a generic instantiation',
    resolvers: [AliasOfInstantiation],
    expected: `
type Query {
  f: UserPage!
}

type UserPage {
  items: [UserPageItems!]!
  total: Float!
  pageCount: Float!
}

type UserPageItems {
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
  f: Readonly!
}

type Readonly {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'scalar passed through an alias of Promise',
    resolvers: [ScalarThroughPromiseAlias],
    expected: { error: 'Unsupported GraphQL unknown output type' },
  },
  {
    label: 'inferred inline object return',
    resolvers: [InferredInlineObject],
    expected: `
type Query {
  f: Object!
}

type Object {
  user: ObjectUser!
}

type ObjectUser {
  id: String!
  name: String!
}
`,
  },
  {
    label:
      'conditional type that resolves differently for null and undefined (defect: instantiations merged)',
    resolvers: [ConditionalOnNull],
    expected: `
type Query {
  a: Choice!
  b: Choice!
}

type NullExtendsTAlphaBeta {
  gamma: String!
}

type Gamma {
  gamma: String!
}

union Choice = NullExtendsTAlphaBeta | Gamma
# unions {"Choice":{"NullExtendsTAlphaBeta":["gamma"],"Gamma":["gamma"]}}
`,
  },
  {
    label:
      'conditional type that resolves differently for a readonly array (defect: instantiations merged)',
    resolvers: [ConditionalOnReadonly],
    expected: `
type Query {
  a: Mutability!
  b: Mutability!
}

type TExtendsUnknownAlphaBeta {
  gamma: String!
}

type Gamma {
  gamma: String!
}

union Mutability = TExtendsUnknownAlphaBeta | Gamma
# unions {"Mutability":{"TExtendsUnknownAlphaBeta":["gamma"],"Gamma":["gamma"]}}
`,
  },
  {
    label:
      'object whose property type depends on null in the type argument (defect: fields merged)',
    resolvers: [ConditionalProperty],
    expected: `
type Query {
  a: Nullability!
  b: Nullability!
}

type Nullability {
  picked: NullabilityPicked!
}

type NullabilityPicked {
  alpha: String!
  beta: String!
}
`,
  },
  {
    label: 'arrays of same-named types from two modules as type arguments (defect: fields merged)',
    resolvers: [SameNameArrayArguments],
    expected: `
type Query {
  a: Box!
  b: Box!
}

type Box {
  value: [BoxValue!]!
}

type BoxValue {
  id: String!
  name: String!
  email: String!
}
`,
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
    label: 'alias declared in a generic function, used over two types (defect: fields merged)',
    resolvers: [LocalAliasTwice],
    expected: `
type Query {
  a: Flags!
  b: Flags!
}

type Flags {
  id: Boolean!
  name: Boolean!
  title: Boolean!
}
`,
  },
  {
    label:
      'alias declared in a generic function, used over two types with the same keys (defect: fields merged)',
    resolvers: [LocalAliasSameKeys],
    expected: `
type Query {
  a: Wrapped!
  b: Wrapped!
}

type Wrapped {
  value: WrappedValue!
}

type WrappedValue {
  id: String!
  name: String!
  title: String!
}
`,
  },
  {
    label: 'recursive object type (defect: build error)',
    resolvers: [RecursiveObject],
    expected: { error: 'Unsupported GraphQL unknown output type' },
  },
  {
    label: 'recursive generic type (defect: build error)',
    resolvers: [RecursiveGeneric],
    expected: { error: 'Unsupported GraphQL unknown output type' },
  },
  {
    label: 'mutually recursive object types (defect: build error)',
    resolvers: [MutuallyRecursiveObjects],
    expected: { error: 'Unsupported GraphQL unknown output type' },
  },
  {
    label: 'Result of a Page of a deep chain of types (defect: build error)',
    resolvers: [DeepChain],
    expected: { error: 'Unsupported GraphQL unknown output type' },
  },
  {
    label: 'type reached through two paths at two levels',
    resolvers: [Diamond],
    expected: `
type Query {
  f: Top!
}

type Top {
  left: TopLeft!
  right: TopRight!
}

type TopLeft {
  first: TopLeftFirst!
  second: TopLeftSecond!
}

type TopLeftFirst {
  value: String!
}

type TopLeftSecond {
  value: String!
}

type TopRight {
  first: TopRightFirst!
  second: TopRightSecond!
}

type TopRightFirst {
  value: String!
}

type TopRightSecond {
  value: String!
}
`,
  },
  {
    label: 'generic that instantiates itself without end',
    resolvers: [UnboundedGeneric],
    expected: { error: 'Unsupported GraphQL unknown output type' },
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
    label:
      'return annotation that spells a Promise declared in the same file (defect: scalar read through another type)',
    resolvers: [DeclaredPromise],
    expected: `
type Query {
  f: Cents!
}

scalar Cents
`,
  },
  {
    label: 'scalar in the return annotation of an inherited method (defect: scalar lost)',
    resolvers: [InheritedScalar],
    expected: `
type Query {
  price: PricePayload!
}

type PricePayload {
  cents: Float!
}
`,
  },
  {
    label:
      'scalar as a nullable array element, in parentheses and in ReadonlyArray (defect: scalar lost)',
    resolvers: [ScalarInParentheses],
    expected: `
type Query {
  f: Ledger!
}

type Ledger {
  entries: [LedgerEntries]!
  generic: [LedgerGeneric]!
  paren: LedgerParen!
}

type LedgerEntries {
  cents: Float!
}

type LedgerGeneric {
  cents: Float!
}

type LedgerParen {
  cents: Float!
}
`,
  },
  {
    label: 'scalar on a class getter (defect: scalar lost)',
    resolvers: [ScalarOnGetter],
    expected: `
type Query {
  f: Receipt!
}

type Receipt {
  label: String!
  total: ReceiptTotal!
}

type ReceiptTotal {
  cents: Float!
}
`,
  },
  {
    label: 'scalar kept by Readonly and Partial (defect: scalar lost)',
    resolvers: [ScalarThroughMappedTypes],
    expected: `
type Query {
  readonly: Readonly!
  partial: Partial!
}

type Readonly {
  total: ReadonlyTotal!
  lines: [ReadonlyLines!]
}

type ReadonlyTotal {
  cents: Float!
}

type ReadonlyLines {
  cents: Float!
}

type Partial {
  label: String
  amount: PartialAmount
}

type PartialAmount {
  cents: Float!
}
`,
  },
  {
    label: 'scalar on a class property and a constructor parameter property (defect: scalar lost)',
    resolvers: [ScalarOnClassProperties],
    expected: `
type Query {
  f: Tab!
}

type Tab {
  closed: TabClosed!
  opened: TabOpened!
}

type TabClosed {
  cents: Float!
}

type TabOpened {
  cents: Float!
}
`,
  },
  {
    label:
      'scalar kept by Required, Pick, Omit, an intersection and an interface extension (defect: scalar lost)',
    resolvers: [ScalarThroughKeptProperties],
    expected: `
type Query {
  f: KeptScalars!
}

type KeptScalars {
  required: KeptScalarsRequired!
  picked: KeptScalarsPicked!
  omitted: KeptScalarsOmitted!
  intersected: KeptScalarsIntersected!
  extended: KeptScalarsExtended!
}

type KeptScalarsRequired {
  total: KeptScalarsRequiredTotal!
  lines: [KeptScalarsRequiredLines!]!
}

type KeptScalarsRequiredTotal {
  cents: Float!
}

type KeptScalarsRequiredLines {
  cents: Float!
}

type KeptScalarsPicked {
  amount: KeptScalarsPickedAmount!
}

type KeptScalarsPickedAmount {
  cents: Float!
}

type KeptScalarsOmitted {
  amount: KeptScalarsOmittedAmount!
}

type KeptScalarsOmittedAmount {
  cents: Float!
}

type KeptScalarsIntersected {
  total: KeptScalarsIntersectedTotal!
  lines: [KeptScalarsIntersectedLines!]
  at: String!
}

type KeptScalarsIntersectedTotal {
  cents: Float!
}

type KeptScalarsIntersectedLines {
  cents: Float!
}

type KeptScalarsExtended {
  memo: String!
  amount: KeptScalarsExtendedAmount!
  note: String!
}

type KeptScalarsExtendedAmount {
  cents: Float!
}
`,
  },
  {
    label:
      'scalar on a property declared in two merged interface declarations (defect: scalar lost)',
    resolvers: [ScalarInMergedInterface],
    expected: `
type Query {
  f: Bill!
}

type Bill {
  amount: BillAmount!
  note: String!
}

type BillAmount {
  cents: Float!
}
`,
  },
  {
    label:
      'union member whose optional field identifies another member (defect: ambiguous at runtime)',
    resolvers: [OptionalFieldOverlap],
    expected: `
type Query {
  f: Figure!
}

type Disc {
  radius: Float!
  side: Float
}

type Tile {
  side: Float!
}

union Figure = Disc | Tile
# unions {"Figure":{"Disc":["radius","side"],"Tile":["side"]}}
`,
  },
  {
    label: 'union of classes that differ only in accessors (defect: unresolvable at runtime)',
    resolvers: [SameShapedClasses],
    expected: `
type Query {
  f: Litter!
}

type Kitten {
  name: String!
  meow: String!
}

type Puppy {
  name: String!
  bark: String!
}

union Litter = Kitten | Puppy
# unions {"Litter":{"Kitten":["name","meow"],"Puppy":["name","bark"]}}
`,
  },
  {
    label: 'union of classes with accessors and distinct fields (defect: unresolvable at runtime)',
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
# unions {"Sighting":{"Sparrow":["wingspan","song"],"Trout":["fins","splash"]}}
`,
  },
  {
    label:
      'union member identified by a field another member declares as a getter (defect: unresolvable at runtime)',
    resolvers: [AccessorDeclaredByAnotherMember],
    expected: `
type Query {
  f: Chorus!
}

type Sparrow {
  wingspan: Float!
  song: String!
}

type Singer {
  song: String!
}

union Chorus = Sparrow | Singer
# unions {"Chorus":{"Sparrow":["wingspan","song"],"Singer":["song"]}}
`,
  },
  {
    label: 'two inline returns whose enum literals normalize alike (defect: enum values merged)',
    resolvers: [QueryItemStatus, MutationItemStatus],
    expected: `
type Query {
  item: ItemPayload!
}

type Mutation {
  item: ItemPayload!
}

type ItemPayload {
  status: ItemPayloadStatus!
}

enum ItemPayloadStatus {
  ABSENT
  IN_STOCK
}
`,
  },
  {
    label: 'enum list inside a generic (defect: values not converted at runtime)',
    resolvers: [EnumListInGeneric],
    expected: `
type Query {
  f: EnumPage!
}

type EnumPage {
  items: [EnumPageItems!]!
}

enum EnumPageItems {
  IN_STOCK
  ABSENT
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
  IN_STOCK
  ABSENT
}
`,
  },
  {
    label: 'enum literals that become one GraphQL value (defect: duplicate enum value)',
    resolvers: [EnumValueCollision],
    expected: `
type Query {
  f: Cased!
}

type Cased {
  value: CasedValue!
}

enum CasedValue {
  FOO
  FOO
}
`,
  },
  {
    label: 'list of lists of an enum (defect: values not converted at runtime)',
    resolvers: [NestedEnumList],
    expected: `
type Query {
  f: [[State!]!]!
}

enum State {
  ACTIVE
  DISABLED
}
`,
  },
  {
    label: 'field name reserved by GraphQL (defect: invalid schema)',
    resolvers: [ReservedFieldName],
    expected: `
type Query {
  f: Reserved!
}

type Reserved {
  __typename: String!
  id: String!
}
`,
  },
  {
    label: 'type whose only property is a unique symbol brand (defect: invalid schema)',
    resolvers: [OnlyBrandProperty],
    expected: `
type Query {
  f: OnlyBrand!
}

type OnlyBrand {

}
`,
  },
  {
    label: 'mutation without a query (defect: every request fails)',
    resolvers: [MutationOnly],
    expected: `
type Mutation {
  rename: User!
}

type User {
  id: String!
  name: String!
}
`,
  },
  {
    label: '@ResolveField on Page<User> when the query returns its alias (defect: orphan type)',
    resolvers: [AliasReturnedGenericParent],
    expected: `
type Query {
  f: UserPage!
}

type UserPage {
  items: [UserPageItems!]!
  total: Float!
}

type UserPageItems {
  id: String!
  name: String!
}

type Page {
  pageCount: Float!
}
`,
  },
  {
    label: '@ResolveField on Readonly<User> when the query returns User (defect: orphan type)',
    resolvers: [MappedParentField],
    expected: `
type Query {
  f: User!
}

type User {
  id: String!
  name: String!
}

type Readonly {
  upper: String!
}
`,
  },
  {
    label: '@ResolveField on a type no field returns (defect: orphan type)',
    resolvers: [UnreturnedParentField],
    expected: `
type Query {
  f: User!
}

type User {
  id: String!
  name: String!
}

type Post {
  extra: Float!
}
`,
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
  profile: Object!
}

type Object {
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

type Post {
  words: Float!
  id: String!
  title: String!
}

type User {
  latest: Post!
  id: String!
  name: String!
}
`,
  },
  {
    label: 'nullable array type arguments, aliased and inline (defect: build error)',
    resolvers: [NullableArrayAlias],
    expected: { error: 'Duplicate GraphQL field with incompatible type: Box.value' },
  },
  {
    label: 'alias of a nullable union alias, one and two levels (defect: build error)',
    resolvers: [TwoLevelNullableAlias],
    expected: { error: 'GraphQL type name conflict: NullablePet is used as both union and object' },
  },
  {
    label: 'nested Pick with several keys',
    resolvers: [NestedMultiKeyPick],
    expected: `
type Query {
  f: PickHolder!
}

type PickHolder {
  picked: PickHolderPicked!
}

type PickHolderPicked {
  email: String!
  plan: String!
}
`,
  },
  {
    label: 'nested Omit with several keys',
    resolvers: [NestedMultiKeyOmit],
    expected: `
type Query {
  f: OmitHolder!
}

type OmitHolder {
  rest: OmitHolderRest!
}

type OmitHolderRest {
  id: String!
}
`,
  },
  {
    label: 'alias of a nested Pick with several keys',
    resolvers: [AliasedMultiKeyPick],
    expected: `
type Query {
  f: ContactHolder!
}

type ContactHolder {
  contact: ContactHolderContact!
}

type ContactHolderContact {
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
    label: 'generic resolver class returning its type parameter (defect: type parameter published)',
    resolvers: [GenericClassReturn],
    expected: `
type Query {
  f: T!
}

type T {
  id: String!
  name: String!
}
`,
  },
  {
    label: 'generic method returning its type parameter (defect: type parameter published)',
    resolvers: [GenericMethodReturn],
    expected: `
type Query {
  f: T!
}

type T {
  id: String!
  name: String!
}
`,
  },
  {
    label:
      'generic method passing its type parameter as a type argument (defect: type parameter ignored)',
    resolvers: [GenericMethodTypeArgument],
    expected: `
type Query {
  f: Page!
}

type Page {
  items: [PageItems!]!
  total: Float!
}

type PageItems {
  id: String!
  name: String!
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
    ... on Success { value { name } }
    ... on Failure { error { message } }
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
    expected: { data: { f: { __typename: 'Success', value: { name: 'Ada' } } } },
  },
  {
    label: 'a failure',
    resolvers: [FailingResult],
    query: resultSelection,
    expected: { data: { f: { __typename: 'Failure', error: { message: 'boom' } } } },
  },
  {
    label: 'a nullable Result returning null (defect: unknown member types)',
    resolvers: [NullableResult],
    query: resultSelection,
    expected: {
      errors: [
        { message: 'Unknown type "Success".', locations: [{ line: 4, column: 12 }] },
        { message: 'Unknown type "Failure".', locations: [{ line: 5, column: 12 }] },
      ],
    },
  },
  {
    label: 'an alias of Promise<Result<T, E>> (defect: build error)',
    resolvers: [PromiseAliasResult],
    query: resultSelection,
    expected: { error: 'Unsupported GraphQL unknown output type' },
  },
  {
    label: 'a union member',
    resolvers: [DirectUnion],
    query: unionMemberSelection,
    expected: { data: { f: { __typename: 'Cat', meow: 'meow' } } },
  },
  {
    label: 'a union member that omits its optional field (defect: unresolvable)',
    resolvers: [OptionalFieldUnionMember],
    query: optionalFieldSelection,
    expected: {
      errors: [
        {
          message:
            'GraphQL union Shape could not resolve exactly one member for value fields: radius',
          locations: [{ line: 1, column: 3 }],
          path: ['f'],
        },
      ],
      data: null,
    },
  },
  {
    label: 'a union member that has a @ResolveField (defect: unresolvable)',
    resolvers: [FieldOnUnionMember],
    query: memberFieldSelection,
    expected: {
      errors: [
        {
          message:
            'GraphQL union Shape could not resolve exactly one member for value fields: radius',
          locations: [{ line: 1, column: 3 }],
          path: ['f'],
        },
      ],
      data: null,
    },
  },
  {
    label: 'a scalar imported through a barrel',
    resolvers: [ScalarThroughBarrel],
    query: scalarSelection,
    expected: { data: { direct: { total: 1299 }, barrel: { fee: 500 } } },
  },
  {
    label: 'a nullable boolean type argument (defect: build error)',
    resolvers: [BooleanTypeArgument],
    query: booleanSelection,
    expected: {
      error: 'GraphQL output union support is limited to nullable values and string enums',
    },
  },
  {
    label: 'a TypeScript enum',
    resolvers: [TsEnum],
    query: enumSelection,
    expected: { data: { root: 'LOW', holder: { level: 'HIGH' } } },
  },
  {
    label: 'a recursive object type (defect: build error)',
    resolvers: [RecursiveObject],
    query: recursiveSelection,
    expected: { error: 'Unsupported GraphQL unknown output type' },
  },
  {
    label: 'mutually recursive object types (defect: build error)',
    resolvers: [MutuallyRecursiveObjects],
    query: mutualSelection,
    expected: { error: 'Unsupported GraphQL unknown output type' },
  },
  {
    label: 'a deep chain of types inside a Result (defect: build error)',
    resolvers: [DeepChain],
    query: deepSelection,
    expected: { error: 'Unsupported GraphQL unknown output type' },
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
    label: 'a Promise declared in the same file (defect: scalar read through another type)',
    resolvers: [DeclaredPromise],
    query: declaredPromiseSelection,
    expected: {
      errors: [
        {
          message: 'Field "f" must not have a selection since type "Cents!" has no subfields.',
          locations: [{ line: 1, column: 5 }],
        },
      ],
    },
  },
  {
    label: 'a scalar returned by an inherited method (defect: scalar lost)',
    resolvers: [InheritedScalar],
    query: inheritedScalarSelection,
    expected: {
      errors: [
        {
          message:
            'Field "price" of type "PricePayload!" must have a selection of subfields. Did you mean "price { ... }"?',
          locations: [{ line: 1, column: 3 }],
        },
      ],
    },
  },
  {
    label: 'scalars as nullable array elements (defect: scalar lost)',
    resolvers: [ScalarInParentheses],
    query: ledgerSelection,
    expected: {
      errors: [
        {
          message:
            'Field "entries" of type "[LedgerEntries]!" must have a selection of subfields. Did you mean "entries { ... }"?',
          locations: [{ line: 1, column: 7 }],
        },
        {
          message:
            'Field "generic" of type "[LedgerGeneric]!" must have a selection of subfields. Did you mean "generic { ... }"?',
          locations: [{ line: 1, column: 15 }],
        },
        {
          message:
            'Field "paren" of type "LedgerParen!" must have a selection of subfields. Did you mean "paren { ... }"?',
          locations: [{ line: 1, column: 23 }],
        },
      ],
    },
  },
  {
    label: 'a scalar on a class getter (defect: scalar lost)',
    resolvers: [ScalarOnGetter],
    query: getterSelection,
    expected: {
      errors: [
        {
          message:
            'Field "total" of type "ReceiptTotal!" must have a selection of subfields. Did you mean "total { ... }"?',
          locations: [{ line: 1, column: 13 }],
        },
      ],
    },
  },
  {
    label: 'scalars kept by Readonly and Partial (defect: scalar lost)',
    resolvers: [ScalarThroughMappedTypes],
    query: mappedScalarSelection,
    expected: {
      errors: [
        {
          message:
            'Field "total" of type "ReadonlyTotal!" must have a selection of subfields. Did you mean "total { ... }"?',
          locations: [{ line: 1, column: 14 }],
        },
        {
          message:
            'Field "amount" of type "PartialAmount" must have a selection of subfields. Did you mean "amount { ... }"?',
          locations: [{ line: 1, column: 32 }],
        },
      ],
    },
  },
  {
    label: 'scalars on a class property and a constructor parameter property (defect: scalar lost)',
    resolvers: [ScalarOnClassProperties],
    query: tabSelection,
    expected: {
      errors: [
        {
          message:
            'Field "opened" of type "TabOpened!" must have a selection of subfields. Did you mean "opened { ... }"?',
          locations: [{ line: 1, column: 7 }],
        },
        {
          message:
            'Field "closed" of type "TabClosed!" must have a selection of subfields. Did you mean "closed { ... }"?',
          locations: [{ line: 1, column: 14 }],
        },
      ],
    },
  },
  {
    label:
      'scalars kept by Required, Pick, Omit, an intersection and an interface extension (defect: scalar lost)',
    resolvers: [ScalarThroughKeptProperties],
    query: keptScalarSelection,
    expected: {
      errors: [
        {
          message:
            'Field "total" of type "KeptScalarsRequiredTotal!" must have a selection of subfields. Did you mean "total { ... }"?',
          locations: [{ line: 1, column: 18 }],
        },
        {
          message:
            'Field "lines" of type "[KeptScalarsRequiredLines!]!" must have a selection of subfields. Did you mean "lines { ... }"?',
          locations: [{ line: 1, column: 24 }],
        },
        {
          message:
            'Field "amount" of type "KeptScalarsPickedAmount!" must have a selection of subfields. Did you mean "amount { ... }"?',
          locations: [{ line: 1, column: 41 }],
        },
        {
          message:
            'Field "amount" of type "KeptScalarsOmittedAmount!" must have a selection of subfields. Did you mean "amount { ... }"?',
          locations: [{ line: 1, column: 60 }],
        },
        {
          message:
            'Field "total" of type "KeptScalarsIntersectedTotal!" must have a selection of subfields. Did you mean "total { ... }"?',
          locations: [{ line: 1, column: 83 }],
        },
        {
          message:
            'Field "amount" of type "KeptScalarsExtendedAmount!" must have a selection of subfields. Did you mean "amount { ... }"?',
          locations: [{ line: 1, column: 102 }],
        },
      ],
    },
  },
  {
    label: 'a scalar on a merged interface property (defect: scalar lost)',
    resolvers: [ScalarInMergedInterface],
    query: billSelection,
    expected: {
      errors: [
        {
          message:
            'Field "amount" of type "BillAmount!" must have a selection of subfields. Did you mean "amount { ... }"?',
          locations: [{ line: 1, column: 7 }],
        },
      ],
    },
  },
  {
    label: 'a scalar behind an alias of a nullable scalar (defect: scalar lost)',
    resolvers: [NullableScalarAlias],
    query: refundSelection,
    expected: {
      errors: [
        {
          message:
            'Field "amount" of type "RefundAmount" must have a selection of subfields. Did you mean "amount { ... }"?',
          locations: [{ line: 1, column: 7 }],
        },
      ],
    },
  },
  {
    label: 'a class instance in a union of classes with accessors (defect: unresolvable)',
    resolvers: [ClassesWithAccessors],
    query: sightingSelection,
    expected: {
      errors: [
        {
          message:
            'GraphQL union Sighting could not resolve exactly one member for value fields: wingspan',
          locations: [{ line: 1, column: 3 }],
          path: ['f'],
        },
      ],
      data: null,
    },
  },
  {
    label: 'inline returns whose enum literals normalize alike (defect: value rejected at runtime)',
    resolvers: [QueryItemStatus, MutationItemStatus],
    query: itemStatusSelection,
    expected: {
      errors: [
        {
          message: 'Enum "ItemPayloadStatus" cannot represent value: "in-stock"',
          locations: [{ line: 1, column: 10 }],
          path: ['item', 'status'],
        },
      ],
      data: null,
    },
  },
  {
    label: 'an enum list inside a generic (defect: values not converted)',
    resolvers: [EnumListInGeneric],
    query: enumListSelection,
    expected: {
      errors: [
        {
          message: 'Enum "EnumPageItems" cannot represent value: "in-stock"',
          locations: [{ line: 1, column: 7 }],
          path: ['f', 'items', 0],
        },
      ],
      data: null,
    },
  },
  {
    label: 'an enum list returned by a @ResolveField (defect: values not converted)',
    resolvers: [EnumFromFieldResolver],
    query: fieldEnumSelection,
    expected: {
      errors: [
        {
          message: 'Enum "Stock" cannot represent value: "in-stock"',
          locations: [{ line: 1, column: 7 }],
          path: ['f', 'stock', 0],
        },
      ],
      data: null,
    },
  },
  {
    label: 'a recursive generic type (defect: build error)',
    resolvers: [RecursiveGeneric],
    query: recursiveGenericSelection,
    expected: { error: 'Unsupported GraphQL unknown output type' },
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
    label: 'a mutation without a query (defect: every request fails)',
    resolvers: [MutationOnly],
    query: mutationSelection,
    expected: { error: 'Query root type must be provided.' },
  },
];

describe('return type contract through the generated runtime', () => {
  it.each(executionRows)('resolves $label', async ({ resolvers, query, expected }) => {
    expect(await observeExecution(resolvers, query)).toEqual(expected);
  });
});
