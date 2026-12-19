import { createApp, http } from '@zeltjs/core';
import { graphql } from '@zeltjs/graphql';

import { ProductIdScalar } from './catalog/catalog.scalars';
import { HealthController } from './entry/http/health.controller';
import { StorefrontResolver } from './graphql/storefront.resolver';
import { StorefrontMutationResolver } from './graphql/storefront-mutation.resolver';

export const createGraphqlDogfoodingApp = () =>
  createApp([
    http({
      path: '/api',
      controllers: [HealthController],
      children: [
        http({
          path: '/v1',
          children: [
            graphql({
              path: '/graphql',
              resolvers: [StorefrontResolver, StorefrontMutationResolver],
              scalars: [ProductIdScalar],
            }),
          ],
        }),
      ],
    }),
  ]);
