import 'drizzle-metadata';

declare module 'drizzle-metadata' {
  interface TableMetadata {
    /** GraphQL type name of the table. Defaults to the PascalCase export name. */
    graphqlName?: string;
    /** Keeps the table out of the GraphQL schema while relation inference still sees it. */
    graphqlHidden?: boolean;
  }

  interface RelationMetadata {
    /** Skips GraphQL generation for this direction while preserving Drizzle relation inference. */
    graphqlHidden?: boolean;
  }

  interface ColumnMetadata {
    /** Keeps the column out of the GraphQL type. */
    graphqlHidden?: boolean;
  }
}
