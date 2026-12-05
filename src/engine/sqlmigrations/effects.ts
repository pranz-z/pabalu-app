import type { Location, Unknown } from '../../shared/index.js'
import type { QueryEffects } from '../supabase/effects.js'
import { keyOf, type Database, type ForeignKey, type Table } from './schema.js'
import { closing, isName, isSym, splitCommas, statements, tokenize, type Token } from './sql.js'

type Op = 'create' | 'update' | 'delete' | 'upsert'

const harmless = new Set(['BEGIN', 'COMMIT', 'ROLLBACK', 'START', 'SAVEPOINT', 'RELEASE', 'SET', 'USE', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN', 'PRAGMA', 'END', 'ANALYZE', 'VACUUM'])
const system = /^(?:information_schema|performance_schema|sys|mysql)$|^sqlite_/i
// Words that cannot be an alias after a table name.
const notAlias = new Set(['WHERE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'CROSS', 'NATURAL', 'FULL', 'ON', 'USING', 'GROUP', 'ORDER', 'LIMIT', 'HAVING', 'UNION', 'EXCEPT', 'INTERSECT',
  'WINDOW', 'SET', 'VALUES', 'USE', 'IGNORE', 'FORCE', 'PARTITION', 'FOR', 'LOCK', 'RETURNING', 'INDEXED', 'NOT', 'STRAIGHT_JOIN', 'WITH', 'SELECT', 'FROM', 'OFFSET', 'DUPLICATE', 'LATERAL'])
const joins = new Set(['JOIN', 'INNER', 'LEFT', 'RIGHT', 'CROSS', 'NATURAL', 'FULL', 'STRAIGHT_JOIN'])
const scalarFrom = new Set(['EXTRACT', 'TRIM', 'SUBSTRING', 'SUBSTR', 'OVERLAY', 'POSITION'])

interface Ref { name: string; at: number; system: boolean }

/** The tables named after FROM and JOIN anywhere in the tokens, including subqueries. */
function references(tokens: Token[], problems: (reason: string) => void): Ref[] {
  const found: Ref[] = []
  const words: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (isSym(token, '(')) { words.push(tokens[i - 1]?.up ?? ''); continue }
    if (isSym(token, ')')) { words.pop(); continue }
    if (token.kind !== 'word' || (token.up !== 'FROM' && token.up !== 'JOIN' && token.up !== 'STRAIGHT_JOIN')) continue
    if (token.up === 'FROM' && (scalarFrom.has(words.at(-1) ?? '') || tokens[i - 1]?.up === 'DISTINCT')) continue
    let j = i + 1
    for (;;) {
      if (isSym(tokens[j], '(')) {
        j = closing(tokens, j)
        if (tokens[j]?.up === 'AS') j++
        if (isName(tokens[j]) && !notAlias.has(tokens[j].up)) j++
      } else if (isName(tokens[j])) {
        let name = tokens[j].text, internal = system.test(name) && isSym(tokens[j + 1], '.')
        j++
        while (isSym(tokens[j], '.') && isName(tokens[j + 1])) { name = tokens[j + 1].text; internal ||= system.test(tokens[j - 1].text) && !isSym(tokens[j + 2], '.') ? true : false; j += 2 }
        if (isSym(tokens[j], '(')) { problems(`SQL reads from the function ${name}, which Pabalu doesn't follow`); j = closing(tokens, j) }
        else found.push({ name, at: j, system: internal })
        if (tokens[j]?.up === 'AS') j++
        if (isName(tokens[j]) && !notAlias.has(tokens[j].up)) j++
        while ((tokens[j]?.up === 'USE' || tokens[j]?.up === 'FORCE' || tokens[j]?.up === 'IGNORE') && ['INDEX', 'KEY'].includes(tokens[j + 1]?.up)) j = closing(tokens, j + 2)
        if (tokens[j]?.up === 'INDEXED' && tokens[j + 1]?.up === 'BY') j += 3
      } else break
      if (isSym(tokens[j], ',')) j++
      else break
    }
  }
  return found
}

/** Column names a SET list assigns, or undefined when it can't be read. */
function assigned(tokens: Token[], from: number): string[] | undefined {
  const end = tokens.findIndex((token, i) => i > from && token.kind === 'word' && ['WHERE', 'ORDER', 'LIMIT', 'RETURNING', 'FROM'].includes(token.up))
  const parts = splitCommas(tokens.slice(from + 1, end < 0 ? tokens.length : end))
  const names = parts.map(part => {
    const at = part.findIndex(token => isSym(token, '='))
    return at > 0 && isName(part[at - 1]) ? part[at - 1].text.toLowerCase() : undefined
  })
  return names.every(name => name) ? names as string[] : undefined
}

export function readQuery(db: Database, label: (key: string) => string, sql: string, site: Location): QueryEffects {
  const out: QueryEffects = { reads: [], writes: [], problems: [], directReads: [], directWrites: [] }
  const problem = (reason: string, at: Location = site) => {
    if (!out.problems.some(item => item.reason === reason && item.file === at.file && item.line === at.line)) out.problems.push({ ...at, reason } as Unknown)
  }
  const reads = new Set<string>()

  function read(name: string) {
    const key = keyOf(name)
    if (system.test(name) || key === 'dual') return
    const table = db.tables.get(key)
    if (!table) return problem(`The table ${name} isn't in the migrations Pabalu read`)
    reads.add(label(key))
    note(table)
    if (table.kind === 'view') problem(`${name} is a view, which may read other tables`, { file: table.file, line: table.line })
  }

  function note(table: Table) {
    if (table.uncertain) problem(`The table ${table.name} may have changed in SQL Pabalu can't read`, table.uncertain)
  }

  function triggers(table: Table) {
    for (const trigger of db.triggers.filter(item => item.table === table.key)) problem(`The table ${table.name} has a trigger, which may run more effects`, { file: trigger.file, line: trigger.line })
  }

  function write(name: string, op: Op, via = false): Table | undefined {
    const kind = op === 'upsert' ? 'update' : op
    const key = keyOf(name)
    const table = db.tables.get(key)
    if (!table) { problem(`The table ${name} isn't in the migrations Pabalu read`); return }
    if (table.kind === 'view') { problem(`${name} is a view, and Pabalu doesn't follow writes through views`, { file: table.file, line: table.line }); return }
    note(table)
    triggers(table)
    if (!via) out.directWrites.push({ table: label(key), op })
    else if (!out.writes.some(item => item.table === label(key) && item.op === kind && item.via === 'cascade')) out.writes.push({ table: label(key), op: kind, via: 'cascade' })
    return table
  }

  /** Rows the database changes in other tables because of a foreign key. `columns` limits an update to the key columns it touches. */
  function cascade(table: Table, trigger: 'delete' | 'update', columns?: string[], seen = new Set<string>()) {
    if (seen.has(table.key)) return
    seen.add(table.key)
    for (const link of db.foreignKeys.filter(item => item.to === table.key)) {
      const rule = (trigger === 'delete' ? link.onDelete : link.onUpdate).toUpperCase()
      if (rule === 'RESTRICT' || rule === 'NO ACTION' || rule === '') continue
      if (trigger === 'update' && columns && !link.toColumns.some(column => columns.includes(column.toLowerCase())) && link.toColumns.length) continue
      const child = db.tables.get(link.from)
      if (!child) continue
      const op = rule === 'CASCADE' && trigger === 'delete' ? 'delete' : 'update'
      write(child.name, op, true)
      if (rule === 'CASCADE' && trigger === 'delete') cascade(child, 'delete', undefined, seen)
      else if (rule === 'CASCADE') cascade(child, 'update', undefined, seen)
    }
  }

  function other(tokens: Token[], skip: number[] = []) {
    for (const ref of references(tokens, problem)) if (!skip.includes(ref.at) && !ref.system) read(ref.name)
  }

  const parsed = statements(tokenize(sql, db.dialect))
  for (const { tokens } of parsed) {
    const first = tokens[0]
    if (first.kind === 'sym' && first.text === '(') { other(tokens); continue }
    if (first.kind !== 'word') { problem("Pabalu couldn't read this SQL"); continue }
    const word = first.up
    if (harmless.has(word)) continue
    if (word === 'WITH') { problem("Pabalu doesn't follow SQL WITH statements"); continue }
    if (word === 'SELECT' || word === 'VALUES' || word === 'TABLE') { other(tokens); continue }
    if (word === 'INSERT' || word === 'REPLACE') {
      let i = 1
      let op: Op = word === 'REPLACE' ? 'upsert' : 'create'
      while (i < tokens.length && tokens[i].up !== 'INTO' && !(isName(tokens[i]) && !['LOW_PRIORITY', 'DELAYED', 'HIGH_PRIORITY', 'IGNORE', 'OR', 'REPLACE', 'ABORT', 'FAIL', 'ROLLBACK'].includes(tokens[i].up))) {
        if (tokens[i].up === 'REPLACE') op = 'upsert'
        i++
      }
      if (tokens[i]?.up === 'INTO') i++
      const name = readTarget(tokens, i)
      if (!name) { problem("Pabalu couldn't read the table this SQL writes"); continue }
      for (let k = name.next; k < tokens.length; k++) {
        if (tokens[k].up === 'ON' && tokens[k + 1]?.up === 'DUPLICATE') op = 'upsert'
        if (tokens[k].up === 'DO' && tokens[k + 1]?.up === 'UPDATE') op = 'upsert'
      }
      const table = write(name.name, op)
      if (table && (word === 'REPLACE' || op === 'upsert' && tokens.some(item => item.up === 'REPLACE'))) cascade(table, 'delete')
      other(tokens.slice(name.next))
      continue
    }
    if (word === 'UPDATE') {
      let i = 1
      while (['LOW_PRIORITY', 'IGNORE', 'OR', 'REPLACE', 'ABORT', 'FAIL', 'ROLLBACK'].includes(tokens[i]?.up)) i++
      const name = readTarget(tokens, i)
      if (!name) { problem("Pabalu couldn't read the table this SQL writes"); continue }
      let k = name.next
      if (tokens[k]?.up === 'AS') k++
      if (isName(tokens[k]) && !notAlias.has(tokens[k].up)) k++
      if (isSym(tokens[k], ',') || joins.has(tokens[k]?.up)) {
        problem("Pabalu doesn't follow SQL UPDATE statements on more than one table")
        other(tokens)
        continue
      }
      const set = tokens.findIndex(token => token.up === 'SET')
      const table = write(name.name, 'update')
      const columns = set >= 0 ? assigned(tokens, set) : undefined
      if (table && set < 0) problem("Pabalu couldn't read this SQL UPDATE")
      if (table) {
        if (columns) cascade(table, 'update', columns)
        else problem("Pabalu couldn't read which columns this SQL UPDATE changes, so foreign key actions may be missed")
      }
      other(tokens.slice(Math.max(set, name.next)))
      continue
    }
    if (word === 'DELETE') {
      let i = 1
      while (['LOW_PRIORITY', 'QUICK', 'IGNORE'].includes(tokens[i]?.up)) i++
      if (tokens[i]?.up !== 'FROM') { problem("Pabalu doesn't follow SQL DELETE statements on more than one table"); other(tokens); continue }
      const name = readTarget(tokens, i + 1)
      if (!name) { problem("Pabalu couldn't read the table this SQL writes"); continue }
      if (tokens.some((token, k) => k > name.next && token.up === 'USING')) { problem("Pabalu doesn't follow SQL DELETE statements on more than one table"); other(tokens); continue }
      const table = write(name.name, 'delete')
      if (table) cascade(table, 'delete')
      other(tokens.slice(name.next))
      continue
    }
    if (word === 'TRUNCATE') {
      const name = readTarget(tokens, tokens[1]?.up === 'TABLE' ? 2 : 1)
      if (name) write(name.name, 'delete')
      else problem("Pabalu couldn't read the table this SQL writes")
      continue
    }
    problem(`Pabalu doesn't follow SQL ${word} statements`)
  }
  out.directReads = [...reads]
  return out
}

function readTarget(tokens: Token[], at: number): { name: string; next: number } | undefined {
  if (!isName(tokens[at])) return
  let name = tokens[at].text, next = at + 1
  while (isSym(tokens[next], '.') && isName(tokens[next + 1])) { name = tokens[next + 1].text; next += 2 }
  return { name, next }
}
