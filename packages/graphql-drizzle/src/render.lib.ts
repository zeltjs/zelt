import {
  generatedModelKeyExpression,
  modelIdentity,
  resolverClassName,
} from './generated-module.lib';
import type { Model, ModelRelation } from './schema.types';

const quote = (value: string): string => JSON.stringify(value);
const isIdentifier = (value: string): boolean =>
  /^[$_\p{ID_Start}](?:[$_\p{ID_Continue}]|\u200C|\u200D)*$/u.test(value);
const propertyName = (value: string): string => (isIdentifier(value) ? value : quote(value));
const column = (table: string, key: string): string => `${table}[${quote(key)}]`;
const tableRef = (model: Model): string => `$schema[${quote(model.exportName)}]`;
const pickColumns = (model: Model): string =>
  `globalThis.Pick<${model.name}, ${model.columns.map((item) => quote(item.property)).join(' | ')}>`;

// Escaping `$` and every non-identifier character as `$<hex>$` keeps the alias an identifier
// and distinct per export name; no other internal binding ends with `Row`.
const rowName = (model: Model): string =>
  `$${[...model.exportName]
    .map((char) =>
      char !== '$' && /[\p{ID_Continue}\u200C\u200D]/u.test(char)
        ? char
        : `$${(char.codePointAt(0) ?? 0).toString(16)}$`,
    )
    .join('')}Row`;

const rowSource = (model: Model): string =>
  isIdentifier(model.exportName)
    ? `typeof $schema.${model.exportName}.$inferSelect`
    : `(typeof $schema)[${quote(model.exportName)}]["$inferSelect"]`;

const relationType = (relation: ModelRelation): string => {
  if (relation.kind === 'many') return `readonly ${relation.target}[]`;
  return `${relation.target}${relation.nullable ? ' | null' : ''}`;
};

const renderInterface = (model: Model): string => {
  const row = rowName(model);
  const columns = model.columns.map(({ key, property }) => {
    const type = `${row}[${quote(key)}]`;
    return `  readonly ${propertyName(property)}: ${key === model.primaryKey ? `ID<${type}>` : type};`;
  });
  const relations = model.relations.map(
    (relation) => `  readonly ${propertyName(relation.key)}: ${relationType(relation)};`,
  );
  return `type ${row} = ${rowSource(model)};\n\nexport interface ${model.name} {\n${[...columns, ...relations].join('\n')}\n}`;
};

const hasValues = (model: Model) => model.columns.some((column) => column.property !== 'id');
const needsDatabase = (model: Model) => hasValues(model) || model.relations.length > 0;
const renderValues = (model: Model): string => {
  const table = tableRef(model);
  const pk = column(table, model.primaryKey);
  const selection = model.columns
    .map(({ key, property }) => `      ${propertyName(property)}: ${column(table, key)},`)
    .join('\n');
  return `  @$ResolveMultiField()
  async $drizzleValues(refs: readonly globalThis.Pick<${model.name}, 'id'>[]): globalThis.Promise<globalThis.ReadonlyMap<${model.name}['id'], ${pickColumns(model)}>> {
    if (refs.length === 0) return new globalThis.Map();
    const rows = await this.#database.client.select({
${selection}
    }).from(${table}).where($inArray(${pk}, refs.map(({ id }) => id)));
    const byId = new globalThis.Map(rows.map((row) => [row.id, row] as const));
    const result = new globalThis.Map<${model.name}['id'], ${pickColumns(model)}>();
    for (const { id } of refs) {
      const row = byId.get(id);
      if (!row) throw new globalThis.Error(${quote(`${model.name} `)} + globalThis.String(id) + ' not found');
      result.set(id, row);
    }
    return result;
  }`;
};

const renderRequired = (model: Model, relation: ModelRelation, targetPick: string): string => {
  return relation.kind === 'one' && !relation.nullable
    ? `
    const required = new globalThis.Map<${model.name}['id'], ${targetPick}>();
    for (const { id } of refs) {
      const value = result.get(id);
      if (!value) throw new globalThis.Error(${quote(`${model.name}.${relation.key}: missing target for `)} + globalThis.String(id));
      required.set(id, value);
    }
    return required;`
    : '\n    return result;';
};

const renderRelation = (model: Model, relation: ModelRelation): string => {
  const source = tableRef(model);
  const pk = column(source, model.primaryKey);
  const targetId = column('target', relation.targetPrimaryKey);
  const joins = relation.joins
    .map((join) => `$eq(${column(source, join.source)}, ${column('target', join.target)})`)
    .join(', ');
  const targetPick = `globalThis.Pick<${relation.target}, 'id'>`;
  const resultType = relation.kind === 'many' ? `${targetPick}[]` : `${targetPick} | null`;
  const returnType =
    relation.kind === 'many'
      ? `readonly ${targetPick}[]`
      : `${targetPick}${relation.nullable ? ' | null' : ''}`;
  // A one relation holds at most one target per parent; a second match is a broken schema
  // contract, not a choice between targets.
  const accumulate =
    relation.kind === 'many'
      ? `      result.get(row.parentId)?.push({ id: row.targetId });`
      : `      if (result.get(row.parentId)) throw new globalThis.Error(${quote(`${model.name}.${relation.key}: more than one target for `)} + globalThis.String(row.parentId));
      result.set(row.parentId, { id: row.targetId });`;
  const order = relation.kind === 'many' ? `\n      .orderBy($asc(${targetId}))` : '';
  const required = renderRequired(model, relation, targetPick);
  return `  @$Relation(${quote(relation.key)})
  async ${propertyName(`$drizzleRelation_${relation.key}`)}(refs: readonly globalThis.Pick<${model.name}, 'id'>[]): globalThis.Promise<globalThis.ReadonlyMap<${model.name}['id'], ${returnType}>> {
    if (refs.length === 0) return new globalThis.Map();
    const target = $${model.dialect}Alias($schema[${quote(relation.targetExport)}], ${quote(`zelt_${model.exportName}_${relation.key}`)});
    const rows = await this.#database.client.select({ parentId: ${pk}, targetId: ${targetId} })
      .from(${source}).innerJoin(target, $and(${joins}))
      .where($inArray(${pk}, refs.map(({ id }) => id)))${order};
    const result = new globalThis.Map<${model.name}['id'], ${resultType}>(refs.map(({ id }) => [id, ${relation.kind === 'many' ? '[]' : 'null'}]));
    for (const row of rows) {
${accumulate}
    }${required}
  }`;
};

export type RenderOptions = {
  readonly schemaImport: string;
  readonly databaseImport: string;
  readonly databaseExport: string;
  /** Machine-independent identity of the generated file, shared with the registration check. */
  readonly source: string;
  readonly header: string;
};

const renderImports = (models: readonly Model[], options: RenderOptions): string[] => {
  const dialects = [
    ...new Set(models.filter((model) => model.relations.length > 0).map((model) => model.dialect)),
  ];
  const ordered = models.some((model) =>
    model.relations.some((relation) => relation.kind === 'many'),
  );
  const values = models.some(hasValues);
  if (!models.some(needsDatabase))
    return [
      options.header,
      "import type { ID } from '@zeltjs/graphql';",
      `import * as $schema from ${quote(options.schemaImport)};`,
    ];
  return [
    options.header,
    `import { inject as $inject } from '@zeltjs/core';`,
    `import { ${models.some((model) => model.relations.length > 0) ? 'Relation as $Relation, ' : ''}${values ? 'ResolveMultiField as $ResolveMultiField, ' : ''}type ID } from '@zeltjs/graphql';`,
    `import { ${dialects.length > 0 ? 'and as $and, ' : ''}${ordered ? 'asc as $asc, ' : ''}${dialects.length > 0 ? 'eq as $eq, ' : ''}inArray as $inArray } from 'drizzle-orm';`,
    ...dialects.map(
      (dialect) =>
        `import { alias as $${dialect}Alias } from 'drizzle-orm/${dialect === 'pg' ? 'pg' : 'sqlite'}-core';`,
    ),
    `import * as $schema from ${quote(options.schemaImport)};`,
    `import { ${options.databaseExport} as $Database } from ${quote(options.databaseImport)};`,
  ];
};
export const renderModels = (models: readonly Model[], options: RenderOptions): string => {
  if (models.length === 0) return `${options.header}\nexport {};\n`;
  const imports = renderImports(models, options);
  // Internal bindings carry `$`, which GraphQL type names cannot, so no model can shadow them;
  // globals are read through `globalThis` because a model may take a global's name.
  const classes = models.map(
    (model) => `export abstract class ${resolverClassName(model.name)} {
  static readonly [$zeltDrizzleModel] = ${quote(modelIdentity(options.source, model.name))};
${needsDatabase(model) ? '  readonly #database = $inject($Database);' : ''}

${hasValues(model) ? renderValues(model) : ''}${model.relations.map((relation) => `\n\n${renderRelation(model, relation)}`).join('')}
}`,
  );
  return `${imports.join('\n')}\n\nconst $zeltDrizzleModel = ${generatedModelKeyExpression};\n\n${models.map(renderInterface).join('\n\n')}\n\n${classes.join('\n\n')}\n`;
};
