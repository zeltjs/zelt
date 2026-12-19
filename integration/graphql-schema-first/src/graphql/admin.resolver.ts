import { Mutation, Query, Resolver } from '@zeltjs/graphql';

import { Gql } from '../generated/admin';

@Resolver()
export class AdminResolver {
  @Query()
  orderCount(): Gql.Query.orderCount.Result {
    return 3;
  }

  @Query('Gql')
  latest(): Gql.Query.Gql.Result {
    return { id: 'latest' };
  }

  @Query('StandardSchemaV1')
  standard(): boolean {
    return true;
  }

  @Query('readGraphqlArgs')
  read(): boolean {
    return true;
  }

  @Query('validateGraphqlArgs')
  validate(): boolean {
    return true;
  }

  @Mutation()
  acknowledge(input = Gql.Mutation.acknowledge.args()): Gql.Mutation.acknowledge.Result {
    return { id: input.id };
  }
}
