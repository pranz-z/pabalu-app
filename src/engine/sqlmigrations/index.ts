import { createHash } from 'node:crypto'
import type { Diagnostic, Location, Model, Relation } from '../../shared/index.js'
import { readQuery } from './effects.js'
import { keyOf, replay, type Database } from './schema.js'
import type { Dialect } from './sql.js'
import type { QueryEffects } from '../supabase/effects.js'
import { downMigration, upSections } from '../supabase/files.js'

export type { Dialect } from './sql.js'

export interface SqlCatalog {
  dialect: Dialect
  tables: Database['tables']
  foreignKeys: Database['foreignKeys']
  label(key: string): string
  models: Model[]
  relations: Relation[]
  schemaFiles: string[]
  symbolHashes: Record<string, string>
  query(sql: string, site: Location): QueryEffects
}

/** Numbered or named `.sql` files in the folders apps keep migrations in. */
export const sqlMigration = /(?:^|\/)(?:db|database|sql|migrations?|schema|sqlite|mysql|mariadb|planetscale|libsql|turso)(?:\/[\w.-]+)*\/[^/]+\.sql$|(?:^|\/)(?:schema|init|database|db|tables)\.sql$|^[^/]+\.sql$/i
/** Other readers own these folders. */
const owned = /^(?:supabase|prisma|drizzle|node_modules)\//i
const tooLarge = 2_000_000
const mysqlPath = /mysql|planetscale|maria/i
const sqlitePath = /sqlite|libsql|turso/i

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value) ?? '').digest('hex')
const byName = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

/** The migration files each dialect reads. With one dialect in the project it takes every file; with two, a file must name its database. */
export function migrationsFor(files: ReadonlyMap<string, string>, dialect: Dialect, both: boolean): string[] {
  return [...files.keys()].filter(file => sqlMigration.test(file) && !owned.test(file) && !downMigration.test(file) && (files.get(file)?.length ?? 0) < tooLarge && (!both || (dialect === 'mysql' ? mysqlPath : sqlitePath).test(file))).sort(byName)
}

export function readSql(dialect: Dialect, files: ReadonlyMap<string, string>, order: string[], diagnostics: Diagnostic[], taken: ReadonlySet<string>): SqlCatalog {
  const db = replay(dialect, upSections(files, order), order, diagnostics)
  const label = (key: string) => {
    let name = db.tables.get(key)?.name ?? key
    while (taken.has(name)) name = dialect + '.' + name
    return name
  }
  const { models, relations, symbolHashes } = describe(db, label)
  return { dialect, tables: db.tables, foreignKeys: db.foreignKeys, label, models, relations, schemaFiles: order, symbolHashes, query: (sql, site) => readQuery(db, label, sql, site) }
}

function describe(db: Database, label: (key: string) => string) {
  const models: Model[] = []
  const symbolHashes: Record<string, string> = Object.create(null)
  for (const table of db.tables.values()) {
    const name = label(table.key)
    const links = db.foreignKeys.filter(link => link.from === table.key)
    const primary = new Set(table.keys.filter(key => key.primary).flatMap(key => key.columns.map(column => column.toLowerCase())))
    const unique = new Set(table.keys.flatMap(key => key.columns.map(column => column.toLowerCase())))
    models.push({
      file: table.file, line: table.line, name, kind: table.kind === 'view' ? 'view' : 'model',
      fields: table.columns.map(column => {
        const id = column.name.toLowerCase()
        const link = links.find(item => item.columns.some(name => name.toLowerCase() === id))
        return {
          file: column.file, line: column.line, name: column.name, type: column.type, list: false,
          optional: !column.notNull && !primary.has(id),
          structureHash: digest([column.type, column.notNull, column.default, primary.has(id), unique.has(id), link && [link.to, link.onDelete, link.onUpdate]]),
          ...(unique.has(id) && { key: true }),
          ...(link && { foreignKey: true }),
          ...(column.default !== undefined && { default: column.default }),
        }
      }),
    })
    symbolHashes[table.file + '#' + name] = digest([table.columns.map(column => [column.name, column.type, column.notNull, column.default]), links.map(link => [link.to, link.columns, link.onDelete, link.onUpdate])])
  }
  const shown = new Map(db.tables.entries())
  const relations: Relation[] = db.foreignKeys.flatMap(link => {
    const from = shown.get(link.from), to = shown.get(link.to)
    return from && to && link.columns.length ? [{ file: link.file, line: link.line, from: label(link.from), field: link.columns[0], to: label(link.to) }] : []
  })
  return { models, relations, symbolHashes }
}

export { keyOf }
