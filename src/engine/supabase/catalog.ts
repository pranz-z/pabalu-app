import { createHash } from 'node:crypto'
import type { Diagnostic, Location, Model, Relation } from '../../shared/index.js'
import { text } from './ast.js'
import { downMigration, migrationFile, postgresMigration, schemaFile, upSections } from './files.js'
import { effectsReader, platformTable, type Effects, type Operation, type QueryEffects } from './effects.js'
import { replay, type Database } from './replay.js'
import { loadParser } from './sql.js'

export interface Catalog {
  models: Model[]
  relations: Relation[]
  schemaFiles: string[]
  symbolHashes: Record<string, string>
  /** The name shown for a table, given as schema.table or as a bare public name. */
  label(table: string): string
  effects(table: string, ops: readonly Operation[]): Effects
  rpc(schema: string, name: string): Effects
  query(sql: string, site: Location): QueryEffects
  /** Tables a PostgREST select embeds. Undefined when one can't be resolved. */
  embedded(table: string | undefined, select: string): string[] | undefined
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value) ?? '').digest('hex')
const keyOf = (table: string) => table.includes('.') ? table : 'public.' + table

export async function readSupabase(files: ReadonlyMap<string, string>, diagnostics: Diagnostic[], taken: ReadonlySet<string> = new Set(), mode: 'supabase' | 'postgres' = 'supabase'): Promise<Catalog> {
  const byName = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
  const migrations = [...files.keys()].filter(file => (mode === 'postgres' ? postgresMigration : migrationFile).test(file) && !downMigration.test(file)).sort(byName)
  const schemas = mode === 'supabase' ? [...files.keys()].filter(file => schemaFile.test(file)).sort(byName) : []
  const schemaFiles = [...migrations, ...schemas]

  function label(table: string) {
    const key = keyOf(table)
    const name = key.slice(key.indexOf('.') + 1)
    const display = key.startsWith('public.') && !taken.has(name) ? name : key
    if (mode === 'supabase') return display
    let unique = display
    while (taken.has(unique)) unique = 'postgres.' + unique
    return unique
  }

  function unreadable(at: Location, reason: string): Catalog {
    const none = (): Effects => ({ reads: [], writes: [], problems: [{ file: at.file, line: at.line, reason }] })
    return { models: [], relations: [], schemaFiles, symbolHashes: {}, label, effects: none, rpc: none,
      query: (_, site) => ({ reads: [], writes: [], directReads: [], directWrites: [], problems: [{ ...site, reason }] }), embedded: (_, select) => select.includes('(') ? undefined : [] }
  }

  if (!schemaFiles.length) {
    if (mode === 'postgres') return unreadable({ file: '', line: 1 }, 'No numbered PostgreSQL migrations were found in db/ or db/migrations/. Table effects cannot be checked')
    return unreadable({ file: '', line: 1 }, "No SQL was found in supabase/migrations or supabase/schemas, so triggers, cascades and access rules can't be checked")
  }
  let parser
  try {
    parser = await loadParser()
  } catch {
    const at = { file: schemaFiles[0], line: 1 }
    diagnostics.push({ ...at, message: 'Unable to start the SQL parser' })
    return unreadable(at, "The SQL parser couldn't start, so database effects can't be checked")
  }

  const order = [...migrations.map(file => ({ file, declarative: false })), ...schemas.map(file => ({ file, declarative: true }))]
  const db = replay(parser, upSections(files, schemaFiles), order, diagnostics)
  const { models, relations, symbolHashes } = describe(db, label)
  const reader = effectsReader(parser, db, label)
  const site = { file: schemaFiles[0], line: 1 }
  const cache = new Map<string, Effects>()
  function cached(key: string, read: () => Effects) {
    let value = cache.get(key)
    if (!value) cache.set(key, value = read())
    return value
  }

  return {
    models, relations, schemaFiles, symbolHashes, label,
    effects: (table, ops) => cached(`table:${table}:${ops}`, () => reader.table(keyOf(table), ops, site)),
    rpc: (schema, name) => cached(`rpc:${schema}.${name}`, () => reader.routine(schema + '.' + name, site)),
    query: (sql, at) => reader.query(sql, at),
    embedded: (table, select) => embedded(db, table === undefined ? undefined : keyOf(table), select),
  }
}

function describe(db: Database, label: (table: string) => string) {
  const models: Model[] = []
  const symbolHashes: Record<string, string> = Object.create(null)
  for (const table of db.tables.values()) {
    if (!table.created) continue
    const name = label(table.key)
    const links = db.foreignKeys.filter(link => link.from === table.key)
    const primary = new Set(table.keys.filter(key => key.primary).flatMap(key => key.columns))
    const unique = new Set(table.keys.flatMap(key => key.columns))
    models.push({
      file: table.file, line: table.line, name, kind: 'model',
      fields: table.columns.map(column => {
        const link = links.find(item => item.columns.includes(column.name))
        return {
          file: column.file, line: column.line, name: column.name, type: column.type, list: column.list,
          optional: !column.notNull && !primary.has(column.name),
          structureHash: digest([column.value, primary.has(column.name), unique.has(column.name), link && [link.to, link.onDelete, link.onUpdate]]),
          ...(unique.has(column.name) && { key: true }),
          ...(link && { foreignKey: true }),
          ...(column.default !== undefined && { default: column.default }),
        }
      }),
    })
    symbolHashes[table.file + '#' + name] = digest([
      table.columns.map(column => [column.name, column.type, column.list, column.notNull, column.value]),
      links.map(link => [link.to, link.columns, link.onDelete, link.onUpdate]),
    ])
  }
  for (const view of db.views.values()) {
    const name = label(view.key)
    const select = view.query?.SelectStmt
    const fields = (select?.targetList ?? []).flatMap((item: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const column = item.ResTarget?.name ?? text(item.ResTarget?.val?.ColumnRef?.fields?.at(-1))
      return column ? [{ file: view.file, line: view.line, name: column as string, type: 'from query', optional: false, list: false }] : []
    })
    models.push({ file: view.file, line: view.line, name, kind: 'view', fields })
    symbolHashes[view.file + '#' + name] = digest(view.query)
  }
  const shown = new Set(models.map(model => model.name))
  const relations: Relation[] = db.foreignKeys.flatMap(link => {
    const from = label(link.from), to = label(link.to)
    return shown.has(from) && shown.has(to) && link.columns.length ? [{ file: link.file, line: link.line, from, field: link.columns[0], to }] : []
  })
  return { models, relations, symbolHashes }
}

function embedded(db: Database, table: string | undefined, select: string): string[] | undefined {
  const plain = select.replace(/\s+|"/g, '')
  if (!plain.includes('(')) return []
  if (!table) return
  const schema = table.slice(0, table.indexOf('.') + 1)
  const found = new Set<string>()
  let resolved = 0
  for (const match of plain.matchAll(/([A-Za-z_]\w*)((?:!\w+)*)\(/g)) {
    resolved++
    const [whole, name] = match
    if (/^(?:count|sum|avg|min|max)$/.test(name) && plain[match.index + whole.length] === ')') continue
    if (db.tables.get(schema + name)?.created || db.views.has(schema + name) || (platformTable(schema + name) && db.tables.has(schema + name))) {
      found.add(schema + name)
      continue
    }
    // An embed can also name the linking column or constraint.
    const links = db.foreignKeys.filter(link => link.name === name || link.columns.includes(name))
    if (!links.length) return
    for (const link of links) {
      found.add(link.to)
      if (link.name === name) found.add(link.from)
    }
  }
  return resolved === plain.split('(').length - 1 ? [...found] : undefined
}
