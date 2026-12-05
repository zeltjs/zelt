import { createClassDecorator, createMethodDecorator } from '../../index';
import type { User as OtherUser } from './type-names-other';

type Success<T> = { type: 'Success'; readonly value: T };
type Failure<E> = { type: 'Failure'; readonly error: E };
type Outcome<T, E> = Success<T> | Failure<E>;
type Later<T, E> = Promise<Outcome<T, E>>;
type User = { readonly id: string };
type AppError = { readonly message: string };
type Renamed = Outcome<User, AppError>;
type Holder<T> = { readonly optional?: T; readonly nullable: T | null };
type Leaf = { readonly leaf: string };
type Branch = { readonly children: readonly Tree[] };
type Tree = Leaf | Branch;

interface IBox<T> {
  readonly boxed: T;
}
class CBox<T> {
  constructor(readonly boxed: T) {}
}

const user: User = { id: '1' };
const success: Success<User> = { type: 'Success', value: user };

@createClassDecorator({ own: true })
export class TypeNames {
  @createMethodDecorator({})
  generic(): Outcome<User, AppError> {
    return success;
  }

  @createMethodDecorator({})
  nullable(): Outcome<User, AppError> | null {
    return null;
  }

  @createMethodDecorator({})
  promised(): Promise<Outcome<User, AppError> | null> {
    return Promise.resolve(null);
  }

  @createMethodDecorator({})
  promiseAlias(): Later<User, AppError> {
    return Promise.resolve(success);
  }

  @createMethodDecorator({})
  renamed(): Renamed {
    return success;
  }

  @createMethodDecorator({})
  holder(): Holder<Outcome<User, AppError>> {
    return { nullable: null };
  }

  @createMethodDecorator({})
  list(): readonly Outcome<User, AppError>[] {
    return [];
  }

  @createMethodDecorator({})
  interfaceBox(): IBox<User> {
    return { boxed: user };
  }

  @createMethodDecorator({})
  classBox(): CBox<User> {
    return new CBox(user);
  }

  @createMethodDecorator({})
  inline(): { readonly user: User } {
    return { user };
  }

  @createMethodDecorator({})
  mapped(): Partial<User> {
    return {};
  }

  @createMethodDecorator({})
  sameName(): readonly [User, OtherUser] {
    return [user, { id: '2', email: 'a@example.com' }];
  }

  @createMethodDecorator({})
  recursive(): Tree {
    return { leaf: 'leaf' };
  }

  @createMethodDecorator({})
  inferred() {
    return user;
  }
}

abstract class BaseNames<T> {
  @createMethodDecorator({})
  inherited(): Promise<User> {
    return Promise.resolve(user);
  }

  @createMethodDecorator({})
  inheritedGeneric(value: T): T {
    return value;
  }
}

@createClassDecorator({ own: true })
export class InheritedNames extends BaseNames<User> {}
