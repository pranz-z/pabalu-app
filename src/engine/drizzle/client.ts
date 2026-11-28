import { core } from './config.js'

export const drizzleFactory = (module?: string, name?: string) => !!module?.startsWith('drizzle-orm/') && name === 'drizzle'
export const expressionHelper = (module?: string, name?: string) => module === 'drizzle-orm' && !!name &&
  /^(eq|ne|and|or|not|gt|gte|lt|lte|inArray|notInArray|isNull|isNotNull|like|ilike|between|exists|asc|desc|count|sum|avg|min|max|getTableColumns)$/.test(name)
export const readableDrizzle = (module: string, name?: string) => drizzleFactory(module,name) || expressionHelper(module,name) ||
  (module === 'drizzle-orm' && (name === 'relations' || name === 'sql')) ||
  (core.test(module) && !!name && /^(pgTable|sqliteTable|mysqlTable|pgSchema|foreignKey|primaryKey|unique|index|uniqueIndex|text|uuid|integer|int|smallint|bigint|serial|bigserial|boolean|blob|real|numeric|decimal|varchar|char|timestamp|date|time|json|jsonb|doublePrecision|float|double|tinyint|mediumint|binary|varbinary|datetime|year)$/.test(name))
