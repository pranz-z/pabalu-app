import { createHash } from 'node:crypto'
import { Node, SyntaxKind, type CallExpression, type Project, type SourceFile, type Type } from 'ts-morph'
import type { Diagnostic, Model, Relation } from '../../shared/index.js'
import { location } from '../project/compiler.js'
import { definition, importSite, staticString, unwrap } from '../project/syntax.js'
import type { SqlCatalog } from '../sqlmigrations/index.js'
import type { Column, ForeignKey, Key, Table } from '../sqlmigrations/schema.js'
import { queryFactory, type QueryLibrary } from './modules.js'

/** The tables of a Knex or Kysely app, from its migrations and setup code and from Kysely's `DB` type. */
export interface QueryCatalog {
  tables: Map<string, Table & { library: QueryLibrary }>
  foreignKeys: ForeignKey[]
  /** The model name a table is shown under. */
  label(key: string): string
  models: Model[]
  relations: Relation[]
  schemaFiles: string[]
  symbolHashes: Record<string, string>
  /** Kysely's CamelCasePlugin is in use: the code names tables and columns in camelCase. */
  camelCase: boolean
}

/** `userSession` → `user_session`, as Kysely's CamelCasePlugin maps names. */
export const snakeOf = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()

export const keyOf = (name: string) => name.toLowerCase()
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value) ?? '').digest('hex')
const byPath = (a: SourceFile, b: SourceFile) => a.getFilePath() < b.getFilePath() ? -1 : a.getFilePath() > b.getFilePath() ? 1 : 0

const knexTypes: Record<string, string> = {
  increments: 'integer', bigIncrements: 'bigint', integer: 'integer', bigInteger: 'bigint', bigint: 'bigint', tinyint: 'tinyint', smallint: 'smallint', mediumint: 'mediumint',
  text: 'text', string: 'varchar', float: 'float', double: 'double', decimal: 'decimal', boolean: 'boolean', date: 'date', datetime: 'datetime', dateTime: 'datetime',
  time: 'time', timestamp: 'timestamp', binary: 'binary', enu: 'enum', enum: 'enum', json: 'json', jsonb: 'jsonb', uuid: 'uuid', geometry: 'geometry', geography: 'geography', point: 'point',
}
/** Column modifiers that don't change what Pabalu shows. */
const knexQuiet = new Set(['index', 'comment', 'collate', 'first', 'after', 'withKeyName', 'deferrable', 'checkPositive', 'checkNegative', 'checkIn', 'checkNotIn', 'checkBetween', 'checkLength', 'checkRegex', 'checkPositive', 'unsigned', 'alter', 'onUpdate', 'useNativeType', 'existingType', 'primaryKey'])
/** Table-level calls that don't change what Pabalu shows. */
const knexTableQuiet = new Set(['index', 'dropIndex', 'comment', 'engine', 'charset', 'collate', 'inherits', 'check', 'dropChecks', 'setNullable', 'dropNullable', 'dropForeign', 'dropUnique', 'dropPrimary', 'queryContext', 'unique', 'primary'])
const kyselyColumnQuiet = new Set(['autoIncrement', 'identity', 'generatedAlwaysAsIdentity', 'generatedByDefaultAsIdentity', 'unsigned', 'check', 'modifyEnd', 'modifyFront', 'nullsNotDistinct', 'generatedAlwaysAs', 'stored', 'onUpdate', 'ifNotExists'])
const kyselyTableQuiet = new Set(['ifNotExists', 'temporary', 'onCommit', 'addCheckConstraint', 'modifyEnd', 'modifyFront', 'execute', 'compile', 'addIndex', 'dropIndex', 'dropConstraint', 'cascade', 'ifExists', 'alterColumn', 'modifyColumn', 'addUniqueConstraint', 'addPrimaryKeyConstraint', 'toOperationNode', 'setSchema'])

interface Draft extends Table { library: QueryLibrary }

/** The function a node sits in is the undo half of a migration. */
function inDown(node: Node): boolean {
  for (let at: Node | undefined = node.getParent(); at; at = at.getParent()) {
    if (!(Node.isFunctionDeclaration(at) || Node.isFunctionExpression(at) || Node.isArrowFunction(at) || Node.isMethodDeclaration(at))) continue
    const name = Node.isFunctionDeclaration(at) || Node.isMethodDeclaration(at) ? at.getName() : Node.isFunctionExpression(at) ? at.getName() : undefined
    if (name === 'down') return true
    const parent = at.getParent()
    if (Node.isVariableDeclaration(parent) && parent.getName() === 'down') return true
    if (Node.isPropertyAssignment(parent) && parent.getName() === 'down') return true
    if (Node.isBinaryExpression(parent) && /(?:^|\.)down$/.test(parent.getLeft().getText())) return true
  }
  return false
}

/** `a.b(x).c(y)`, from the `.schema` access outward: each method name with its call. */
function chainFrom(start: Node): { name: string; call: CallExpression }[] {
  const chain: { name: string; call: CallExpression }[] = []
  let at: Node = start
  for (;;) {
    const access = at.getParent()
    if (!access || !Node.isPropertyAccessExpression(access) || access.getExpression() !== at) break
    const call = access.getParent()
    if (!call || !Node.isCallExpression(call) || call.getExpression() !== access) break
    chain.push({ name: access.getName(), call })
    at = call
  }
  return chain
}

/** The calls on a callback's parameter, inner first: `t.integer('a').notNullable()` gives integer, notNullable. */
function paramChain(expression: Node, param: string): { name: string; call: CallExpression }[] | undefined {
  const chain: { name: string; call: CallExpression }[] = []
  let at = unwrap(expression)
  while (Node.isCallExpression(at)) {
    const target = at.getExpression()
    if (!Node.isPropertyAccessExpression(target)) return
    chain.unshift({ name: target.getName(), call: at })
    at = unwrap(target.getExpression())
  }
  return Node.isIdentifier(at) && at.getText() === param && chain.length ? chain : undefined
}

/** A callback written inline, or a `const` or function declaration it names. */
function callback(node: Node): Node {
  const value = unwrap(node)
  if (!Node.isIdentifier(value)) return value
  const found = definition(value)
  if (Node.isFunctionDeclaration(found)) return found
  const init = Node.isVariableDeclaration(found) ? found.getInitializer() : undefined
  return init ? unwrap(init) : value
}

function literal(node: Node | undefined): string | undefined {
  return node ? staticString(node) : undefined
}

function names(node: Node | undefined): string[] | undefined {
  if (!node) return
  const value = unwrap(node)
  if (Node.isArrayLiteralExpression(value)) {
    const found = value.getElements().map(literal)
    return found.every(item => item !== undefined) ? found as string[] : undefined
  }
  const one = literal(value)
  return one === undefined ? undefined : [one]
}

function defaultText(node: Node | undefined): string | undefined {
  if (!node) return
  const value = unwrap(node)
  const text = literal(value)
  if (text !== undefined) return `'${text}'`
  if (/\.fn\.now\(\)$/.test(value.getText())) return 'now()'
  if (Node.isTaggedTemplateExpression(value)) return value.getTemplate().getText().slice(1, -1)
  return value.getText()
}

/** `table.column` or `column`, as Knex and Kysely write a reference. */
function splitReference(text: string): { table?: string; column: string } {
  const parts = text.split('.')
  return parts.length > 1 ? { table: parts[parts.length - 2], column: parts[parts.length - 1] } : { column: text }
}

export function readQuerySchema(project: Project, diagnostics: Diagnostic[], taken: ReadonlySet<string>, libraries: ReadonlySet<QueryLibrary>, sql: readonly SqlCatalog[] = []): QueryCatalog {
  const tables = new Map<string, Draft>()
  let foreignKeys: ForeignKey[] = []
  const files = new Set<string>()
  // Tables from `.sql` migrations are already listed by their own reader: queries use them under the same names.
  const listed = new Map<Draft, string>()
  for (const catalog of sql) {
    for (const source of catalog.tables.values()) {
      const table: Draft = { ...source, library: [...libraries][0] }
      tables.set(table.key, table)
      listed.set(table, catalog.label(table.key))
    }
    foreignKeys.push(...catalog.foreignKeys.map(link => ({ ...link })))
    for (const file of catalog.schemaFiles) files.add(file)
  }
  const sources = project.getSourceFiles().filter(source => !source.isDeclarationFile() && !source.getFilePath().includes('/node_modules/')).sort(byPath)

  const unreadable = (node: Node, table?: Draft, message = "Pabalu can't read this schema change") => {
    const at = location(node)
    diagnostics.push({ ...at, message })
    if (table) table.uncertain = at
  }

  for (const source of sources) {
    source.forEachDescendant(node => {
      if (!Node.isPropertyAccessExpression(node) || node.getName() !== 'schema') return
      const chain = chainFrom(node)
      if (!chain.length || inDown(node)) return
      const file = location(node).file
      let used = false
      for (let i = 0; i < chain.length; i++) {
        const { name, call } = chain[i]
        const args = call.getArguments()
        if (name === 'withSchema' || name === 'hasTable' || name === 'hasColumn') continue
        if (name === 'then' || name === 'catch' || name === 'finally' || name === 'execute' || name === 'toString' || name === 'toSQL' || name === 'generateDdlCommands') break
        if ((name === 'createTable' || name === 'createTableIfNotExists' || name === 'createTableLike') && args.length >= 2 || ((name === 'table' || name === 'alterTable') && args.length >= 2)) {
          used = true
          knexTable(name, call, file)
          continue
        }
        if (name === 'createTable' && args.length === 1) {
          used = true
          i = kyselyCreate(chain, i, file)
          continue
        }
        if (name === 'alterTable' && args.length === 1) {
          used = true
          i = kyselyAlter(chain, i)
          continue
        }
        if (name === 'dropTable' || name === 'dropTableIfExists') {
          used = true
          for (const arg of args) {
            const table = literal(arg)
            if (table === undefined) { unreadable(arg); continue }
            drop(table)
          }
          // Kysely: `dropTable(name).ifExists().cascade().execute()`.
          while (chain[i + 1] && ['ifExists', 'cascade'].includes(chain[i + 1].name)) i++
          continue
        }
        if (name === 'renameTable') {
          used = true
          const from = literal(args[0]), to = literal(args[1])
          if (from === undefined || to === undefined) { unreadable(call, from !== undefined ? tables.get(keyOf(from)) : undefined); continue }
          rename(from, to)
          continue
        }
        if (/^(?:create|drop)(?:Index|Type|Schema|Extension|SchemaIfNotExists|ExtensionIfNotExists|SchemaIfExists)$/.test(name) || name === 'dropIndex') {
          // Indexes, types and schemas don't add or remove tables. Skip a Kysely builder's own chain.
          while (chain[i + 1] && !['execute', 'then', 'catch', 'finally'].includes(chain[i + 1].name)) i++
          continue
        }
        used = true
        unreadable(call)
        break
      }
      if (used) files.add(file)
    })
  }

  function drop(name: string) {
    const key = keyOf(name)
    tables.delete(key)
    foreignKeys = foreignKeys.filter(link => link.from !== key)
  }

  function rename(from: string, to: string) {
    const table = tables.get(keyOf(from))
    if (!table) return
    tables.delete(table.key)
    const key = keyOf(to)
    for (const link of foreignKeys) {
      if (link.from === table.key) link.from = key
      if (link.to === table.key) link.to = key
    }
    tables.set(key, { ...table, key, name: to })
  }

  function newTable(name: string, node: Node, library: QueryLibrary): Draft {
    const at = location(node)
    const table: Draft = { key: keyOf(name), name, kind: 'table', file: at.file, line: at.line, columns: [], keys: [], library }
    drop(name)
    tables.set(table.key, table)
    return table
  }

  function addColumn(table: Draft, column: Column) {
    const index = table.columns.findIndex(item => keyOf(item.name) === keyOf(column.name))
    if (index >= 0) table.columns[index] = column
    else table.columns.push(column)
    if (column.primary || column.unique) table.keys.push({ columns: [column.name], primary: column.primary })
  }

  function addForeign(table: Draft, columns: string[], to: string, toColumns: string[], onDelete: string | undefined, onUpdate: string | undefined, node: Node) {
    const at = location(node)
    foreignKeys.push({ from: table.key, columns, to: keyOf(to), toColumns, onDelete: (onDelete ?? 'NO ACTION').toUpperCase(), onUpdate: (onUpdate ?? 'NO ACTION').toUpperCase(), file: at.file, line: at.line })
  }

  /** `createTable(name, t => { ... })` and `table(name, t => { ... })`. */
  function knexTable(method: string, call: CallExpression, file: string) {
    const [nameArg, builder] = call.getArguments()
    const name = literal(nameArg)
    const existing = name !== undefined ? tables.get(keyOf(name)) : undefined
    if (name === undefined) return unreadable(call)
    const table = method.startsWith('create') ? newTable(name, call, 'knex') : existing
    if (!table) return unreadable(call, undefined, `Pabalu can't find the table ${name} this changes`)
    if (method === 'createTableLike') return unreadable(call, table)
    const fn = builder && callback(builder)
    if (!fn || !(Node.isArrowFunction(fn) || Node.isFunctionExpression(fn) || Node.isFunctionDeclaration(fn))) return unreadable(call, table)
    const param = fn.getParameters()[0]?.getName()
    if (!param) return
    const body = fn.getBody()
    if (!body) return unreadable(call, table)
    const statements = Node.isBlock(body) ? body.getStatements() : [body]
    for (const statement of statements) {
      const expression = Node.isExpressionStatement(statement) ? statement.getExpression() : Node.isBlock(body) ? undefined : statement
      const chain = expression && paramChain(expression, param)
      if (!chain) { unreadable(statement, table); continue }
      knexStatement(table, chain, file)
    }
  }

  function knexStatement(table: Draft, chain: { name: string; call: CallExpression }[], file: string) {
    const [{ name: kind, call: head }, ...modifiers] = chain
    const args = head.getArguments()
    const line = location(head).line
    if (kind === 'timestamps') {
      const camel = unwrap(args[2] ?? head).getText() === 'true'
      for (const column of camel ? ['createdAt', 'updatedAt'] : ['created_at', 'updated_at']) {
        addColumn(table, { name: column, type: 'timestamp', notNull: unwrap(args[1] ?? head).getText() === 'true', primary: false, unique: false, file, line })
      }
      return
    }
    if (kind === 'dropTimestamps') { table.columns = table.columns.filter(item => !['created_at', 'updated_at', 'createdat', 'updatedat'].includes(keyOf(item.name))); return }
    if (kind === 'dropColumn' || kind === 'dropColumns') {
      for (const arg of args) {
        const column = literal(arg)
        if (column === undefined) return unreadable(head, table)
        table.columns = table.columns.filter(item => keyOf(item.name) !== keyOf(column))
        foreignKeys = foreignKeys.filter(link => !(link.from === table.key && link.columns.some(item => keyOf(item) === keyOf(column))))
      }
      return
    }
    if (kind === 'renameColumn') {
      const from = literal(args[0]), to = literal(args[1])
      const column = from !== undefined ? table.columns.find(item => keyOf(item.name) === keyOf(from)) : undefined
      if (!column || to === undefined) return unreadable(head, table)
      column.name = to
      for (const link of foreignKeys) if (link.from === table.key) link.columns = link.columns.map(item => keyOf(item) === keyOf(from!) ? to : item)
      return
    }
    if (kind === 'foreign') {
      const columns = names(args[0])
      if (!columns) return unreadable(head, table)
      return knexReference(table, columns, modifiers, head)
    }
    if (kind === 'primary' || kind === 'unique') {
      const columns = names(args[0])
      if (!columns) return unreadable(head, table)
      table.keys.push({ columns, primary: kind === 'primary' } satisfies Key)
      if (kind === 'primary') for (const column of table.columns) if (columns.some(item => keyOf(item) === keyOf(column.name))) { column.primary = true; column.notNull = true }
      return
    }
    if (knexTableQuiet.has(kind)) return
    if (!(kind in knexTypes) && kind !== 'specificType') return unreadable(head, table)
    const increments = kind === 'increments' || kind === 'bigIncrements'
    const name = args.length ? literal(args[0]) : increments ? 'id' : undefined
    if (name === undefined) return unreadable(head, table)
    const type = kind === 'specificType' ? literal(args[1]) ?? 'unknown' : kind === 'string' && args[1] ? `varchar(${unwrap(args[1]).getText()})` : knexTypes[kind]
    const column: Column = { name, type, notNull: increments, primary: increments, unique: false, file, line }
    const rest: { name: string; call: CallExpression }[] = []
    for (const modifier of modifiers) {
      const value = modifier.call.getArguments()[0]
      if (modifier.name === 'primary') { column.primary = true; column.notNull = true }
      else if (modifier.name === 'unique') column.unique = true
      else if (modifier.name === 'notNullable') column.notNull = true
      else if (modifier.name === 'nullable') column.notNull = false
      else if (modifier.name === 'defaultTo' || modifier.name === 'default') column.default = defaultText(value)
      else if (modifier.name === 'references' || modifier.name === 'inTable' || modifier.name === 'onDelete' || modifier.name === 'onUpdate' && rest.length) rest.push(modifier)
      else if (knexQuiet.has(modifier.name)) continue
      else unreadable(modifier.call, table)
    }
    addColumn(table, column)
    if (rest.length) knexReference(table, [name], rest, head)
  }

  /** `.references('table.col')`, or `.references('col').inTable('table')`, then `onDelete`/`onUpdate`. */
  function knexReference(table: Draft, columns: string[], modifiers: { name: string; call: CallExpression }[], node: Node) {
    let target: string | undefined, toColumns: string[] = [], onDelete: string | undefined, onUpdate: string | undefined
    for (const { name, call } of modifiers) {
      const value = call.getArguments()[0]
      if (name === 'references') {
        const list = names(value)
        if (!list?.length) return unreadable(call, table)
        const parts = list.map(splitReference)
        target = parts[0].table ?? target
        toColumns = parts.map(item => item.column)
      } else if (name === 'inTable') {
        target = literal(value)
        if (target === undefined) return unreadable(call, table)
      } else if (name === 'onDelete') onDelete = literal(value)
      else if (name === 'onUpdate') onUpdate = literal(value)
      else if (!knexQuiet.has(name)) return unreadable(call, table)
    }
    if (!target) return unreadable(node, table)
    addForeign(table, columns, target, toColumns, onDelete, onUpdate, node)
  }

  /** Kysely: `createTable(name)` followed by its own chain. Gives the index of the last call it read. */
  function kyselyCreate(chain: { name: string; call: CallExpression }[], at: number, file: string): number {
    const head = chain[at].call
    const name = literal(head.getArguments()[0])
    if (name === undefined) { unreadable(head); return skipKysely(chain, at) }
    const table = newTable(name, head, 'kysely')
    return kyselyBody(table, chain, at, file)
  }

  function kyselyAlter(chain: { name: string; call: CallExpression }[], at: number): number {
    const head = chain[at].call
    const name = literal(head.getArguments()[0])
    const table = name !== undefined ? tables.get(keyOf(name)) : undefined
    if (!table) { unreadable(head, undefined, name === undefined ? undefined : `Pabalu can't find the table ${name} this changes`); return skipKysely(chain, at) }
    return kyselyBody(table, chain, at, location(head).file)
  }

  function skipKysely(chain: { name: string; call: CallExpression }[], at: number) {
    while (chain[at + 1] && !['then', 'catch', 'finally'].includes(chain[at + 1].name)) at++
    return at
  }

  function kyselyBody(table: Draft, chain: { name: string; call: CallExpression }[], at: number, file: string): number {
    let i = at + 1
    for (; i < chain.length; i++) {
      const { name, call } = chain[i]
      const args = call.getArguments()
      if (name === 'execute' || name === 'compile') return i
      if (name === 'then' || name === 'catch' || name === 'finally') return i - 1
      if (name === 'addColumn') { kyselyColumn(table, call, file); continue }
      if (name === 'addPrimaryKeyConstraint' || name === 'addUniqueConstraint') {
        const columns = names(args[1])
        if (!columns) { unreadable(call, table); continue }
        table.keys.push({ columns, primary: name === 'addPrimaryKeyConstraint' })
        continue
      }
      if (name === 'addForeignKeyConstraint') {
        const columns = names(args[1]), target = literal(args[2]), toColumns = names(args[3])
        if (!columns || target === undefined || !toColumns) { unreadable(call, table); continue }
        const rules = args[4] ? kyselyRules(args[4], table) : {}
        addForeign(table, columns, splitReference(target).column, toColumns, rules.onDelete, rules.onUpdate, call)
        continue
      }
      if (name === 'dropColumn') {
        const column = literal(args[0])
        if (column === undefined) { unreadable(call, table); continue }
        table.columns = table.columns.filter(item => keyOf(item.name) !== keyOf(column))
        foreignKeys = foreignKeys.filter(link => !(link.from === table.key && link.columns.some(item => keyOf(item) === keyOf(column))))
        continue
      }
      if (name === 'renameColumn') {
        const from = literal(args[0]), to = literal(args[1])
        const column = from !== undefined ? table.columns.find(item => keyOf(item.name) === keyOf(from)) : undefined
        if (!column || to === undefined) { unreadable(call, table); continue }
        column.name = to
        continue
      }
      if (name === 'renameTo') {
        const to = literal(args[0])
        if (to === undefined) { unreadable(call, table); continue }
        rename(table.name, to)
        continue
      }
      if (kyselyTableQuiet.has(name)) continue
      // `as(select)`, `$call(...)` and the like: the table's columns are not all known.
      unreadable(call, table)
    }
    return i - 1
  }

  /** `cb => cb.onDelete('cascade').onUpdate('restrict')`. */
  function kyselyRules(node: Node, table: Draft): { onDelete?: string; onUpdate?: string } {
    const fn = callback(node)
    const found: { onDelete?: string; onUpdate?: string } = {}
    if (!(Node.isArrowFunction(fn) || Node.isFunctionExpression(fn))) { unreadable(node, table); return found }
    const param = fn.getParameters()[0]?.getName()
    const body = fn.getBody()
    const chain = param && !Node.isBlock(body) ? paramChain(body, param) : undefined
    if (!chain) { unreadable(node, table); return found }
    for (const { name, call } of chain) {
      if (name === 'onDelete' || name === 'onUpdate') found[name] = literal(call.getArguments()[0])
      else if (!kyselyColumnQuiet.has(name) && name !== 'deferrable' && name !== 'initiallyDeferred' && name !== 'initiallyImmediate') unreadable(call, table)
    }
    return found
  }

  function kyselyColumn(table: Draft, call: CallExpression, file: string) {
    const [nameArg, typeArg, build] = call.getArguments()
    const name = literal(nameArg)
    if (name === undefined) return unreadable(call, table)
    const typeNode = typeArg && unwrap(typeArg)
    const type = typeNode ? literal(typeNode) ?? (Node.isTaggedTemplateExpression(typeNode) ? typeNode.getTemplate().getText().slice(1, -1) : typeNode.getText()) : 'unknown'
    const column: Column = { name, type: type.toLowerCase(), notNull: false, primary: false, unique: false, file, line: location(call).line }
    let reference: { target: string; column: string } | undefined, onDelete: string | undefined, onUpdate: string | undefined
    if (build) {
      const fn = callback(build)
      const named = Node.isArrowFunction(fn) || Node.isFunctionExpression(fn) || Node.isFunctionDeclaration(fn)
      const param = named ? fn.getParameters()[0]?.getName() : undefined
      const body = param && named ? fn.getBody() : undefined
      const chain = param && body && !Node.isBlock(body) ? paramChain(body, param) : param && body && Node.isBlock(body) && body.getStatements().length === 1 && Node.isReturnStatement(body.getStatements()[0])
        ? paramChain((body.getStatements()[0] as import('ts-morph').ReturnStatement).getExpressionOrThrow(), param) : undefined
      if (!chain) unreadable(build, table)
      for (const { name: modifier, call: step } of chain ?? []) {
        const value = step.getArguments()[0]
        if (modifier === 'primaryKey') { column.primary = true; column.notNull = true }
        else if (modifier === 'notNull') column.notNull = true
        else if (modifier === 'unique') column.unique = true
        else if (modifier === 'defaultTo') column.default = defaultText(value)
        else if (modifier === 'references') {
          const text = literal(value)
          const parts = text !== undefined ? splitReference(text) : undefined
          if (!parts?.table) unreadable(step, table)
          else reference = { target: parts.table, column: parts.column }
        } else if (modifier === 'onDelete') onDelete = literal(value)
        else if (modifier === 'onUpdate') onUpdate = literal(value)
        else if (!kyselyColumnQuiet.has(modifier)) unreadable(step, table)
      }
    }
    addColumn(table, column)
    if (reference) addForeign(table, [name], reference.target, [reference.column], onDelete, onUpdate, call)
  }

  // Kysely's `DB` type: one property per table, whose type's properties are the columns.
  const camelCase = libraries.has('kysely') && sources.some(source => source.getDescendantsOfKind(SyntaxKind.NewExpression).some(item => item.getExpression().getText() === 'CamelCasePlugin'))
  if (libraries.has('kysely')) {
    for (const { node, type } of databaseTypes(sources)) {
      files.add(location(node).file)
      // An index signature (often `Omit<Generated, ...>` whose source isn't in the project) may hide tables or columns.
      const open = !!type.getStringIndexType()
      const declared = type.getSymbol()?.getDeclarations()[0] ?? type.getAliasSymbol()?.getDeclarations()[0] ?? node
      if (open) diagnostics.push({ ...location(declared), message: "Pabalu can't read all of this Kysely DB type" })
      for (const property of type.getProperties()) {
        const name = camelCase ? snakeOf(property.getName()) : property.getName()
        if (tables.has(keyOf(name))) continue
        const declaration = property.getDeclarations()[0]
        if (!declaration) continue
        const at = location(declaration)
        const table: Draft = { key: keyOf(name), name, kind: 'table', file: at.file, line: at.line, columns: [], keys: [], library: 'kysely' }
        const columnsType = property.getTypeAtLocation(declaration)
        if (open || columnsType.getStringIndexType() || columnsType.isAny()) table.uncertain = location(open ? declared : declaration)
        for (const column of columnsType.getProperties()) {
          const place = column.getDeclarations()[0]
          if (!place) continue
          const where = location(place)
          const typeNode = Node.isPropertySignature(place) ? place.getTypeNode() : undefined
          const text = typeNode?.getText() ?? column.getTypeAtLocation(place).getText(place)
          const optional = (Node.isPropertySignature(place) && place.hasQuestionToken()) || /\bnull\b/.test(text)
          table.columns.push({ name: camelCase ? snakeOf(column.getName()) : column.getName(), type: text, notNull: !optional, primary: false, unique: false, file: where.file, line: where.line })
          files.add(where.file)
        }
        tables.set(table.key, table)
      }
    }
  }

  const label = (key: string) => {
    const table = tables.get(key)
    const known = table && listed.get(table)
    if (known) return known
    let name = table?.name ?? key
    while (taken.has(name)) name = (table?.library ?? 'db') + '.' + name
    return name
  }
  const models: Model[] = []
  const symbolHashes: Record<string, string> = Object.create(null)
  for (const table of tables.values()) {
    if (listed.has(table)) continue
    const name = label(table.key)
    const links = foreignKeys.filter(link => link.from === table.key)
    const primary = new Set(table.keys.filter(key => key.primary).flatMap(key => key.columns.map(keyOf)))
    const unique = new Set(table.keys.flatMap(key => key.columns.map(keyOf)))
    models.push({
      file: table.file, line: table.line, name, kind: 'model',
      fields: table.columns.map(column => {
        const id = keyOf(column.name)
        const link = links.find(item => item.columns.some(item => keyOf(item) === id))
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
  const relations: Relation[] = foreignKeys.flatMap(link => tables.has(link.from) && !listed.has(tables.get(link.from)!) && tables.has(link.to) && link.columns.length
    ? [{ file: link.file, line: link.line, from: label(link.from), field: link.columns[0], to: label(link.to) }] : [])
  return { tables, foreignKeys, label, models, relations, schemaFiles: [...files].sort(), symbolHashes, camelCase }
}

/** The type arguments of `new Kysely<DB>()`, `createKysely<DB>()` and `Kysely<DB>` annotations. */
function databaseTypes(sources: SourceFile[]): { node: Node; type: Type }[] {
  const found = new Map<string, { node: Node; type: Type }>()
  const add = (node: Node | undefined) => {
    if (!node || node.getKind() === SyntaxKind.AnyKeyword || node.getKind() === SyntaxKind.UnknownKeyword) return
    const type = node.getType()
    if (!type.isObject() || type.isAny()) return
    const key = type.getText()
    if (!found.has(key)) found.set(key, { node, type })
  }
  for (const source of sources) {
    source.forEachDescendant(node => {
      if (Node.isNewExpression(node) || Node.isCallExpression(node)) {
        const target = node.getExpression()
        const site = importSite(target)
        if (site && queryFactory(site.module, site.name, Node.isNewExpression(node)) === 'kysely') add(node.getTypeArguments()[0])
      } else if (Node.isTypeReference(node)) {
        const site = importSite(node.getTypeName())
        if (site?.module === 'kysely' && (site.name === 'Kysely' || site.name === 'Transaction')) add(node.getTypeArguments()[0])
      }
    })
  }
  return [...found.values()]
}
