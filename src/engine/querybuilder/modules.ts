/** The query builders this reader follows. */
export type QueryLibrary = 'knex' | 'kysely'

/** The calls that make a client: `knex(config)` and `new Kysely(config)`, and Vercel's `createKysely()`. */
export function queryFactory(module?: string, name?: string, construct?: boolean): QueryLibrary | undefined {
  if (module === 'knex' && (name === 'default' || name === 'knex' || name === 'Knex') && construct !== true) return 'knex'
  if (module === 'kysely' && name === 'Kysely' && construct !== false) return 'kysely'
  if (module === '@vercel/postgres-kysely' && name === 'createKysely' && construct !== true) return 'kysely'
}

/** The package a stack id comes from. */
export function queryModule(name: string): QueryLibrary | undefined {
  if (name === 'knex') return 'knex'
  if (name === 'kysely' || name === '@vercel/postgres-kysely') return 'kysely'
}

/**
 * Names from the two packages that can't read or write data by themselves: types, dialects, plugins,
 * migrators' types and the factories, whose clients the reader follows. `sql` is followed by the reader too.
 */
export function queryDataFree(module: string, name?: string) {
  if (!queryModule(module)) return false
  if (name === undefined || name === 'default' || name === '*' || queryFactory(module, name) || queryFactory(module, name, true)) return true
  if (module === 'knex') return /^(?:knex|Knex)$/.test(name)
  return name === 'sql' || /^(?:Kysely|Generated|GeneratedAlways|ColumnType|Selectable|Insertable|Updateable|Transaction|ExpressionBuilder|SelectQueryBuilder|Expression|RawBuilder|Sql|Json|JSONColumnType|Migration|MigrationProvider|NotNull|Nullable|ControlledTransaction|\w+Dialect|\w+Plugin|\w+Adapter|\w+Introspector|\w+QueryCompiler|\w+Driver)$/.test(name)
}
