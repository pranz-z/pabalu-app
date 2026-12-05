import type { Diagnostic } from '../../shared/index.js'
import { closing, isName, isSym, splitCommas, statements, tokenize, withoutDelimiters, type Dialect, type Statement, type Token } from './sql.js'

export interface Column { name: string; type: string; notNull: boolean; primary: boolean; unique: boolean; default?: string; file: string; line: number }
export interface Key { name?: string; columns: string[]; primary: boolean }
export interface ForeignKey { name?: string; from: string; columns: string[]; to: string; toColumns: string[]; onDelete: string; onUpdate: string; file: string; line: number }
export interface Table {
  key: string; name: string; kind: 'table' | 'view'; file: string; line: number
  columns: Column[]; keys: Key[]
  /** A statement Pabalu couldn't read changed this table, so its columns may be out of date. */
  uncertain?: { file: string; line: number }
}
export interface Trigger { name: string; table: string; file: string; line: number }
export interface Database { dialect: Dialect; tables: Map<string, Table>; foreignKeys: ForeignKey[]; triggers: Trigger[] }

export const keyOf = (name: string) => name.toLowerCase()

/** `schema.table` and `table` are the same table: the database name is not part of the key. */
function readName(tokens: Token[], at: number): { name: string; next: number } | undefined {
  if (!isName(tokens[at])) return
  let name = tokens[at].text, next = at + 1
  while (isSym(tokens[next], '.') && isName(tokens[next + 1])) { name = tokens[next + 1].text; next += 2 }
  return { name, next }
}

function columnList(tokens: Token[], at: number): { columns: string[]; next: number } {
  if (!isSym(tokens[at], '(')) return { columns: [], next: at }
  const end = closing(tokens, at)
  const columns = splitCommas(tokens.slice(at + 1, end - 1)).map(part => part[0]?.text).filter((name): name is string => !!name)
  return { columns, next: end }
}

const stop = new Set(['NOT', 'NULL', 'DEFAULT', 'PRIMARY', 'UNIQUE', 'REFERENCES', 'AUTO_INCREMENT', 'AUTOINCREMENT', 'COMMENT', 'CHECK', 'COLLATE', 'GENERATED', 'AS', 'CONSTRAINT', 'ON', 'KEY', 'VISIBLE', 'INVISIBLE', 'COLUMN_FORMAT', 'STORAGE', 'CHARACTER', 'CHARSET'])

function actions(tokens: Token[], at: number) {
  const found = { onDelete: 'NO ACTION', onUpdate: 'NO ACTION' }
  for (let i = at; i < tokens.length; i++) {
    if (tokens[i].up !== 'ON' || !['DELETE', 'UPDATE'].includes(tokens[i + 1]?.up)) continue
    const field = tokens[i + 1].up === 'DELETE' ? 'onDelete' : 'onUpdate'
    const first = tokens[i + 2]?.up, second = tokens[i + 3]?.up
    found[field] = first === 'SET' || first === 'NO' ? first + ' ' + second : first
  }
  return found
}

function references(tokens: Token[], at: number, table: string, columns: string[], name: string | undefined, file: string, line: number): ForeignKey | undefined {
  const target = readName(tokens, at)
  if (!target) return
  const list = columnList(tokens, target.next)
  return { name, from: keyOf(table), columns, to: keyOf(target.name), toColumns: list.columns, ...actions(tokens, list.next), file, line }
}

/** A column definition: `name type constraints`. Inline keys and references come back beside it. */
function column(tokens: Token[], table: string, file: string): { column: Column; foreign?: ForeignKey; key?: Key } | undefined {
  const first = tokens[0]
  if (!first || !isName(first)) return
  let i = 1
  const type: string[] = []
  while (i < tokens.length && !(tokens[i].kind === 'word' && stop.has(tokens[i].up))) {
    if (isSym(tokens[i], '(')) { const end = closing(tokens, i), group = tokens.slice(i, end).map(item => item.text).join(''); if (type.length) type[type.length - 1] += group; else type.push(group); i = end; continue }
    type.push(tokens[i].text)
    i++
  }
  const result: Column = { name: first.text, type: type.join(' ').toLowerCase(), notNull: false, primary: false, unique: false, file, line: first.line }
  let foreign: ForeignKey | undefined
  for (; i < tokens.length; i++) {
    const up = tokens[i].up
    if (up === 'NOT' && tokens[i + 1]?.up === 'NULL') result.notNull = true
    else if (up === 'PRIMARY' && tokens[i + 1]?.up === 'KEY') { result.primary = true; result.notNull = true }
    else if (up === 'UNIQUE') result.unique = true
    else if (up === 'DEFAULT') {
      const value = tokens[i + 1]
      if (isSym(value, '(')) result.default = tokens.slice(i + 1, closing(tokens, i + 1)).map(item => item.text).join('')
      else if (value) result.default = value.kind === 'str' ? `'${value.text}'` : isSym(value, '-') ? '-' + (tokens[i + 2]?.text ?? '') : value.text
    } else if (up === 'REFERENCES') foreign = references(tokens, i + 1, table, [first.text], undefined, file, first.line)
    else if (isSym(tokens[i], '(')) i = closing(tokens, i) - 1
  }
  return { column: result, foreign, key: result.primary || result.unique ? { columns: [first.text], primary: result.primary } : undefined }
}

const tableOptions = new Set(['ENGINE', 'AUTO_INCREMENT', 'DEFAULT', 'CHARACTER', 'CHARSET', 'COLLATE', 'COMMENT', 'ROW_FORMAT', 'STRICT', 'WITHOUT', 'TABLESPACE', 'KEY_BLOCK_SIZE', 'ALGORITHM', 'LOCK', 'CONVERT', 'AVG_ROW_LENGTH', 'CHECKSUM', 'DELAY_KEY_WRITE', 'PACK_KEYS', 'STATS_PERSISTENT', 'UNION', 'INSERT_METHOD', 'DATA', 'MIN_ROWS', 'MAX_ROWS', 'COMPRESSION', 'ENCRYPTION'])

class Replay {
  readonly db: Database
  private file = ''
  constructor(dialect: Dialect, private diagnostics: Diagnostic[]) { this.db = { dialect, tables: new Map(), foreignKeys: [], triggers: [] } }

  run(file: string, source: string) {
    this.file = file
    for (const statement of statements(tokenize(withoutDelimiters(source), this.db.dialect))) this.statement(statement)
  }

  private unreadable(statement: Statement, table?: string) {
    this.diagnostics.push({ file: this.file, line: statement.line, message: "Pabalu can't read this SQL statement" })
    const found = table ? this.db.tables.get(keyOf(table)) : undefined
    if (found) found.uncertain = { file: this.file, line: statement.line }
  }

  private statement(statement: Statement) {
    const { tokens } = statement
    const [first, second] = tokens
    if (!first || first.kind !== 'word') return
    if (first.up === 'CREATE') return this.create(statement)
    if (first.up === 'ALTER' && second?.up === 'TABLE') return this.alter(statement)
    if (first.up === 'DROP') return this.drop(statement)
    if (first.up === 'RENAME' && second?.up === 'TABLE') return this.rename(statement)
    // Seed data, transactions, PRAGMA and the like do not change the schema.
  }

  private create(statement: Statement) {
    const { tokens } = statement
    const heads = new Set(['TABLE', 'VIEW', 'INDEX', 'TRIGGER', 'PROCEDURE', 'FUNCTION', 'EVENT', 'DATABASE', 'SCHEMA', 'USER'])
    let i = 1
    while (i < 12 && i < tokens.length && !heads.has(tokens[i].up)) i++
    const kind = tokens[i]?.up
    if (kind === 'INDEX' || kind === 'PROCEDURE' || kind === 'FUNCTION' || kind === 'EVENT' || kind === 'DATABASE' || kind === 'SCHEMA' || kind === 'USER') {
      if (kind === 'INDEX' && tokens[0].up === 'CREATE' && tokens.slice(0, i).some(item => item.up === 'UNIQUE')) this.uniqueIndex(tokens, i)
      return
    }
    if (kind === 'TRIGGER') return this.trigger(statement, i)
    if (kind === 'VIEW') return this.view(statement, i)
    if (kind !== 'TABLE') return this.unreadable(statement)
    i++
    const guarded = tokens[i]?.up === 'IF' && tokens[i + 1]?.up === 'NOT' && tokens[i + 2]?.up === 'EXISTS'
    if (guarded) i += 3
    const name = readName(tokens, i)
    if (!name) return this.unreadable(statement)
    const key = keyOf(name.name)
    if (guarded && this.db.tables.has(key)) return
    const table: Table = { key, name: name.name, kind: 'table', file: this.file, line: statement.line, columns: [], keys: [] }
    this.db.tables.set(key, table)
    const next = name.next
    if (isSym(tokens[next], '(')) return this.definitions(table, tokens.slice(next + 1, closing(tokens, next) - 1), statement)
    if (tokens[next]?.up === 'LIKE' || (isSym(tokens[next], '(') && tokens[next + 1]?.up === 'LIKE')) {
      const source = readName(tokens, next + 1)
      const from = source && this.db.tables.get(keyOf(source.name))
      if (from) { table.columns = from.columns.map(item => ({ ...item })); table.keys = from.keys.map(item => ({ ...item })) } else table.uncertain = { file: this.file, line: statement.line }
      return
    }
    // CREATE TABLE ... AS SELECT: the columns come from a query.
    table.uncertain = { file: this.file, line: statement.line }
  }

  private definitions(table: Table, tokens: Token[], statement: Statement) {
    for (const part of splitCommas(tokens)) {
      if (!this.constraint(table, part, statement.line)) {
        const found = column(part, table.name, this.file)
        if (!found) { this.unreadable(statement, table.name); continue }
        this.addColumn(table, found)
      }
    }
  }

  private addColumn(table: Table, found: NonNullable<ReturnType<typeof column>>) {
    table.columns = table.columns.filter(item => item.name.toLowerCase() !== found.column.name.toLowerCase())
    table.columns.push(found.column)
    if (found.key) table.keys.push(found.key)
    if (found.foreign) this.db.foreignKeys.push(found.foreign)
  }

  /** A table-level key, index or constraint. Returns false when the part is a column. */
  private constraint(table: Table, part: Token[], line: number): boolean {
    let i = 0, name: string | undefined
    if (part[0].up === 'CONSTRAINT') {
      i = 1
      if (isName(part[i]) && !['PRIMARY', 'UNIQUE', 'FOREIGN', 'CHECK'].includes(part[i].up)) name = part[i++].text
    }
    const word = part[i]?.up
    if (word === 'PRIMARY' && part[i + 1]?.up === 'KEY') {
      const list = columnList(part, part.findIndex((item, at) => at > i && isSym(item, '(')))
      for (const column of table.columns) if (list.columns.some(item => item.toLowerCase() === column.name.toLowerCase())) { column.primary = true; column.notNull = true }
      table.keys.push({ columns: list.columns, primary: true })
      return true
    }
    if (word === 'UNIQUE' || word === 'KEY' || word === 'INDEX' || word === 'FULLTEXT' || word === 'SPATIAL') {
      const open = part.findIndex((item, at) => at > i && isSym(item, '('))
      const label = part.slice(i + 1, open).find(item => isName(item) && !['KEY', 'INDEX', 'USING'].includes(item.up))
      if (open >= 0 && word === 'UNIQUE') table.keys.push({ name: name ?? label?.text, columns: columnList(part, open).columns, primary: false })
      return open >= 0
    }
    if (word === 'FOREIGN' && part[i + 1]?.up === 'KEY') {
      const open = part.findIndex((item, at) => at > i && isSym(item, '('))
      const list = columnList(part, open)
      const after = part.findIndex((item, at) => at >= list.next && item.up === 'REFERENCES')
      const label = part.slice(i + 2, open).find(isName)
      const foreign = after >= 0 && references(part, after + 1, table.name, list.columns, name ?? label?.text, this.file, line)
      if (foreign) this.db.foreignKeys.push(foreign)
      return true
    }
    return word === 'CHECK'
  }

  private uniqueIndex(tokens: Token[], at: number) {
    const on = tokens.findIndex((item, i) => i > at && item.up === 'ON')
    const name = on >= 0 && readName(tokens, on + 1)
    const table = name && this.db.tables.get(keyOf(name.name))
    if (table && name) table.keys.push({ columns: columnList(tokens, name.next).columns, primary: false })
  }

  private trigger(statement: Statement, at: number) {
    const { tokens } = statement
    let i = at + 1
    if (tokens[i]?.up === 'IF') i += 3
    const label = readName(tokens, i)
    const on = tokens.findIndex((item, k) => k > i && item.up === 'ON')
    const table = on >= 0 ? readName(tokens, on + 1) : undefined
    if (!label || !table) return this.unreadable(statement)
    this.db.triggers.push({ name: label.name.toLowerCase(), table: keyOf(table.name), file: this.file, line: statement.line })
  }

  private view(statement: Statement, at: number) {
    const { tokens } = statement
    const name = readName(tokens, at + 1 + (tokens[at + 1]?.up === 'IF' ? 3 : 0))
    if (!name) return this.unreadable(statement)
    const list = columnList(tokens, name.next)
    this.db.tables.set(keyOf(name.name), { key: keyOf(name.name), name: name.name, kind: 'view', file: this.file, line: statement.line, keys: [],
      columns: list.columns.map(item => ({ name: item, type: 'from query', notNull: false, primary: false, unique: false, file: this.file, line: statement.line })) })
  }

  private alter(statement: Statement) {
    const { tokens } = statement
    const target = readName(tokens, tokens[2]?.up === 'ONLY' ? 3 : 2)
    const table = target && this.db.tables.get(keyOf(target.name))
    if (!target || !table) return this.unreadable(statement, target?.name)
    for (const part of splitCommas(tokens.slice(target.next))) {
      if (!this.change(table, part, statement.line)) { this.unreadable(statement, table.name); return }
    }
  }

  private change(table: Table, part: Token[], line: number): boolean {
    const word = part[0]?.up
    const rest = (n: number) => part.slice(n)
    const optional = (n: number, ...words: string[]) => words.includes(part[n]?.up) ? n + 1 : n
    if (word === 'ADD') {
      let i = optional(1, 'COLUMN')
      if (['CONSTRAINT', 'PRIMARY', 'UNIQUE', 'FOREIGN', 'KEY', 'INDEX', 'FULLTEXT', 'SPATIAL', 'CHECK'].includes(part[i]?.up)) return this.constraint(table, rest(1), line)
      if (part[i]?.up === 'IF' && part[i + 1]?.up === 'NOT') i += 3
      if (isSym(part[i], '(')) { for (const item of splitCommas(part.slice(i + 1, closing(part, i) - 1))) if (!this.constraint(table, item, line)) { const found = column(item, table.name, this.file); if (found) this.addColumn(table, found) } return true }
      const found = column(rest(i), table.name, this.file)
      if (!found) return false
      this.addColumn(table, found)
      return true
    }
    if (word === 'DROP') {
      let i = optional(1, 'COLUMN')
      const kind = part[i]?.up
      if (kind === 'PRIMARY') { table.keys = table.keys.filter(item => !item.primary); for (const item of table.columns) item.primary = false; return true }
      if (kind === 'FOREIGN' || kind === 'CONSTRAINT') {
        const label = part[i + (kind === 'FOREIGN' ? 2 : 1)]?.text.toLowerCase()
        this.db.foreignKeys = this.db.foreignKeys.filter(item => !(item.from === table.key && item.name?.toLowerCase() === label))
        table.keys = table.keys.filter(item => item.name?.toLowerCase() !== label)
        return true
      }
      if (kind === 'INDEX' || kind === 'KEY') { const label = part[i + 1]?.text.toLowerCase(); table.keys = table.keys.filter(item => item.name?.toLowerCase() !== label); return true }
      if (part[i]?.up === 'IF' && part[i + 1]?.up === 'EXISTS') i += 2
      const name = part[i]?.text.toLowerCase()
      if (!name) return false
      table.columns = table.columns.filter(item => item.name.toLowerCase() !== name)
      table.keys = table.keys.map(item => ({ ...item, columns: item.columns.filter(column => column.toLowerCase() !== name) })).filter(item => item.columns.length)
      this.db.foreignKeys = this.db.foreignKeys.filter(item => !(item.from === table.key && item.columns.some(column => column.toLowerCase() === name)))
      return true
    }
    if (word === 'RENAME') {
      if (part[1]?.up === 'COLUMN' || (isName(part[1]) && part[2]?.up === 'TO' && !['TO', 'AS', 'INDEX', 'KEY'].includes(part[1].up))) {
        const from = part[part[1].up === 'COLUMN' ? 2 : 1], to = part[part[1].up === 'COLUMN' ? 4 : 3]
        if (!from || !to) return false
        this.renameColumn(table, from.text, to.text)
        return true
      }
      if (part[1]?.up === 'INDEX' || part[1]?.up === 'KEY') return true
      const to = readName(part, optional(1, 'TO', 'AS'))
      if (!to) return false
      this.moveTable(table, to.name)
      return true
    }
    if (word === 'MODIFY' || word === 'CHANGE') {
      let i = optional(1, 'COLUMN')
      let old = part[i]?.text
      if (word === 'CHANGE') i++
      const found = column(rest(i), table.name, this.file)
      if (!found || !old) return false
      if (word === 'MODIFY') old = found.column.name
      this.renameColumn(table, old, found.column.name)
      table.columns = table.columns.map(item => item.name.toLowerCase() === found.column.name.toLowerCase() ? { ...found.column, primary: item.primary || found.column.primary } : item)
      return true
    }
    if (word === 'ALTER') return true
    return !!word && (tableOptions.has(word) || isSym(part[1], '=') || ['ENABLE', 'DISABLE', 'FORCE', 'ORDER', 'ANALYZE', 'OPTIMIZE'].includes(word))
  }

  private renameColumn(table: Table, from: string, to: string) {
    const same = (name: string) => name.toLowerCase() === from.toLowerCase()
    for (const item of table.columns) if (same(item.name)) item.name = to
    for (const item of table.keys) item.columns = item.columns.map(name => same(name) ? to : name)
    for (const link of this.db.foreignKeys) {
      if (link.from === table.key) link.columns = link.columns.map(name => same(name) ? to : name)
      if (link.to === table.key) link.toColumns = link.toColumns.map(name => same(name) ? to : name)
    }
  }

  private moveTable(table: Table, name: string) {
    const key = keyOf(name)
    this.db.tables.delete(table.key)
    for (const link of this.db.foreignKeys) {
      if (link.from === table.key) link.from = key
      if (link.to === table.key) link.to = key
    }
    for (const trigger of this.db.triggers) if (trigger.table === table.key) trigger.table = key
    table.key = key
    table.name = name
    this.db.tables.set(key, table)
  }

  private rename(statement: Statement) {
    for (const part of splitCommas(statement.tokens.slice(2))) {
      const from = readName(part, 0)
      const to = from && part[from.next]?.up === 'TO' ? readName(part, from.next + 1) : undefined
      const table = from && this.db.tables.get(keyOf(from.name))
      if (!from || !to || !table) { this.unreadable(statement, from?.name); continue }
      this.moveTable(table, to.name)
    }
  }

  private drop(statement: Statement) {
    const { tokens } = statement
    const kind = tokens[1]?.up === 'TEMPORARY' ? tokens[2]?.up : tokens[1]?.up
    if (kind === 'TABLE' || kind === 'VIEW') {
      let i = tokens[1]?.up === 'TEMPORARY' ? 3 : 2
      if (tokens[i]?.up === 'IF' && tokens[i + 1]?.up === 'EXISTS') i += 2
      for (const part of splitCommas(tokens.slice(i))) {
        const name = readName(part, 0)
        if (!name) continue
        const table = this.db.tables.get(keyOf(name.name))
        this.db.tables.delete(keyOf(name.name))
        this.db.triggers = this.db.triggers.filter(item => item.table !== keyOf(name.name))
        if (table) this.db.foreignKeys = this.db.foreignKeys.filter(link => link.from !== table.key)
      }
    } else if (kind === 'TRIGGER') {
      const label = readName(tokens, tokens[2]?.up === 'IF' ? 4 : 2)?.name.toLowerCase()
      this.db.triggers = this.db.triggers.filter(item => item.name !== label)
    } else if (kind === 'INDEX' || kind === 'DATABASE' || kind === 'SCHEMA' || kind === 'PROCEDURE' || kind === 'FUNCTION' || kind === 'EVENT' || kind === 'USER') {
      return
    } else this.unreadable(statement)
  }
}

export function replay(dialect: Dialect, files: ReadonlyMap<string, string>, order: string[], diagnostics: Diagnostic[]): Database {
  const state = new Replay(dialect, diagnostics)
  for (const file of order) state.run(file, files.get(file) ?? '')
  return state.db
}
