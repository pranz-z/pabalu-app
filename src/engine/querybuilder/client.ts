import { Node } from 'ts-morph'
import type { CauseCode } from '../../shared/causes.js'
import { alternatives, clone, data, external, promise, properties, settle, type Frame, type Value } from '../analysis/values.js'
import type { Walker } from '../analysis/walker.js'
import { queryFactory, type QueryLibrary } from './modules.js'
import { keyOf, snakeOf, type QueryCatalog } from './schema.js'

type Op = 'select' | 'create' | 'update' | 'delete' | 'upsert'

/** What a builder will do when it runs. Tables are model names. */
export interface QbState {
  op?: Op
  table?: string
  /** No table is expected: Kysely's `selectNoFrom`. */
  noFrom?: boolean
  reads: string[]
  problems: string[]
  attempt?: boolean
  /** `onConflict(...)` waits for `merge()` or `ignore()`. */
  conflict?: boolean
  /** Common table expressions: the name and the tables its query reads. */
  ctes: Record<string, string[]>
}

/**
 * A Knex or Kysely value. A client (callable for Knex), a builder, a Kysely transaction starter (`tx`),
 * a raw SQL fragment, a schema or migration builder, something harmless (`noop`), or a group: the value a callback
 * gets (`where(qb => ...)`, Kysely's expression builder). Tables a group names go to its `sink`, which the outer
 * builder reads.
 */
export interface QbValue {
  kind: 'qb'
  lib: QueryLibrary
  role: 'client' | 'builder' | 'group' | 'raw' | 'tx' | 'schema' | 'noop'
  q: QbState
  site?: Node
  sink?: { reads: string[]; problems: string[] }
  /** The raw SQL text, when known. */
  text?: string
  /** A group read through a member (`eb.fn`, `{ fn }`): calling it calls that member. */
  via?: string
}

const fresh = (ctes: Record<string, string[]> = {}): QbState => ({ reads: [], problems: [], ctes })
const libName = (lib: QueryLibrary) => lib === 'knex' ? 'Knex' : 'Kysely'
const code = (lib: QueryLibrary, what: 'table' | 'call' | 'raw' | 'schema') => `${lib}.${what}` as CauseCode
const tableWords = /\b(?:select|from|insert|update|delete|join|into|merge|truncate|call|exec|execute|with)\b/i

export function sameQuery(left: QbValue, right: Value) {
  return right.kind === 'qb' && left.lib === right.lib && left.role === right.role && left.site === right.site && left.sink === right.sink && left.text === right.text && left.via === right.via && JSON.stringify(left.q) === JSON.stringify(right.q)
}

// Knex builder methods, by what they do.
const knexChain = new Set(['where', 'andWhere', 'orWhere', 'whereNot', 'andWhereNot', 'orWhereNot', 'whereIn', 'whereNotIn', 'orWhereIn', 'orWhereNotIn', 'whereNull', 'whereNotNull', 'orWhereNull', 'orWhereNotNull',
  'whereBetween', 'whereNotBetween', 'orWhereBetween', 'orWhereNotBetween', 'whereLike', 'whereILike', 'orWhereLike', 'orWhereILike', 'whereExists', 'whereNotExists', 'orWhereExists', 'orWhereNotExists',
  'whereJsonObject', 'whereJsonPath', 'whereJsonSupersetOf', 'whereJsonSubsetOf', 'having', 'andHaving', 'orHaving', 'havingIn', 'havingNotIn', 'havingNull', 'havingNotNull', 'havingExists', 'havingNotExists', 'havingBetween', 'havingNotBetween',
  'orderBy', 'groupBy', 'limit', 'offset', 'distinct', 'distinctOn', 'returning', 'as', 'timeout', 'forUpdate', 'forShare', 'forNoKeyUpdate', 'forKeyShare', 'noWait', 'skipLocked',
  'select', 'column', 'columns', 'first', 'pluck', 'count', 'countDistinct', 'min', 'max', 'sum', 'sumDistinct', 'avg', 'avgDistinct', 'clearSelect', 'clearWhere', 'clearGroup', 'clearOrder', 'clearHaving', 'clearCounters', 'clear',
  'hintComment', 'comment', 'debug', 'options', 'connection', 'transacting', 'queryContext', 'withSchema', 'union', 'unionAll', 'intersect', 'except', 'jsonExtract', 'jsonSet', 'jsonInsert', 'jsonRemove', 'on', 'onVal', 'andOn', 'orOn', 'using', 'with', 'withRecursive', 'withMaterialized', 'withNotMaterialized', 'denseRank', 'rank', 'rowNumber', 'partitionBy', 'clone', 'updateFrom'])
const knexJoins = new Set(['join', 'innerJoin', 'leftJoin', 'leftOuterJoin', 'rightJoin', 'rightOuterJoin', 'fullOuterJoin', 'outerJoin', 'crossJoin'])
const knexRaw = new Set(['whereRaw', 'orWhereRaw', 'andWhereRaw', 'havingRaw', 'orHavingRaw', 'orderByRaw', 'groupByRaw', 'selectRaw', 'joinRaw', 'fromRaw', 'onConflictRaw'])
const knexOps: Record<string, Op> = { insert: 'create', update: 'update', del: 'delete', delete: 'delete', truncate: 'delete', increment: 'update', decrement: 'update', upsert: 'upsert' }
const knexRuns = new Set(['then', 'catch', 'finally', 'asCallback', 'stream', 'pipe'])
const knexQuiet = new Set(['toSQL', 'toString', 'toQuery'])
/** Calls that change what a mutable Knex builder does: dropping their result still changes it. */
const knexChanges = new Set([...Object.keys(knexOps), 'from', 'table', 'into', 'merge', 'ignore', 'onConflict', 'union', 'unionAll', 'with', ...knexJoins])

// Kysely builder methods.
const kyselyChain = new Set(['select', 'selectAll', 'where', 'whereRef', 'having', 'havingRef', 'orderBy', 'groupBy', 'limit', 'offset', 'fetch', 'top', 'distinct', 'distinctOn', 'modifyFront', 'modifyEnd',
  'forUpdate', 'forShare', 'forNoKeyUpdate', 'forKeyShare', 'skipLocked', 'noWait', 'as', '$castTo', '$narrowType', '$assertType', '$notNull', '$asTuple', '$asScalar', 'clearSelect', 'clearWhere', 'clearOrderBy', 'clearLimit', 'clearOffset', 'clearGroupBy',
  'union', 'unionAll', 'intersect', 'intersectAll', 'except', 'exceptAll', 'returning', 'returningAll', 'output', 'outputAll', 'values', 'set', 'columns', 'expression', 'defaultValues', 'withPlugin', 'withoutPlugins', 'when', 'whenMatched', 'whenNotMatched'])
const kyselyJoins = new Set(['innerJoin', 'leftJoin', 'rightJoin', 'fullJoin', 'innerJoinLateral', 'leftJoinLateral', 'crossJoin', 'crossJoinLateral', 'crossApply', 'outerApply', 'using', 'from'])
const kyselyRuns = new Set(['execute', 'executeTakeFirst', 'executeTakeFirstOrThrow', 'stream'])
const kyselyQuiet = new Set(['compile', 'toOperationNode', 'explain', 'isSelectQueryBuilder'])
const kyselyStarts: Record<string, Op> = { selectFrom: 'select', insertInto: 'create', replaceInto: 'upsert', updateTable: 'update', deleteFrom: 'delete' }

const builder = (lib: QueryLibrary, q: QbState, site?: Node): QbValue => ({ kind: 'qb', lib, role: 'builder', q, ...(site && { site }) })
const fromState = (base: QbValue, change: Partial<QbState>): QbValue => ({ ...base, q: { ...base.q, ...change } })
const merge = (q: QbState, reads: string[], problems: string[]): QbState => ({ ...q, reads: [...new Set([...q.reads, ...reads])], problems: [...new Set([...q.problems, ...problems])] })

/** A call or `new` of a factory, Kysely's `sql` tag and its helpers, a call of a Knex client, or a method of any of them. */
export function queryInvoke(walk: Walker, target: Value, args: Value[], site: Node, frame: Frame, observe: boolean, construct: boolean): Frame[] | undefined {
  if (target.kind === 'external') {
    const lib = queryFactory(target.module, target.name, construct)
    if (lib) {
      walk.covered.add(site)
      return [settle(frame, { kind: 'qb', lib, role: 'client', q: fresh() })]
    }
    // Kysely's own dialects only carry the connection (a pool) to the client made with them.
    if (target.module === 'kysely' && construct && /^(?:Postgres|Mysql|Sqlite|Mssql)Dialect$/.test(target.name ?? '')) {
      walk.covered.add(site)
      return [settle(frame, { kind: 'external', module: target.module, name: target.name })]
    }
    if (target.module === 'kysely' && target.name === 'sql') {
      walk.covered.add(site)
      const text = Node.isTaggedTemplateExpression(site) ? site.getTemplate().getText().slice(1, -1) : undefined
      return [settle(frame, { kind: 'qb', lib: 'kysely', role: 'raw', q: fresh(), ...(text !== undefined && { text }) })]
    }
    return
  }
  if (target.kind === 'method' && target.receiver.kind === 'external' && target.receiver.module === 'kysely' && target.receiver.name === 'sql') {
    walk.covered.add(site)
    // `sql.raw(text)` is text; `sql.ref`, `sql.id`, `sql.lit`, `sql.table` and `sql.join` only name things.
    const text = target.name === 'raw' ? textOf(args[0]) : target.name === 'join' ? undefined : ''
    return [settle(frame, { kind: 'qb', lib: 'kysely', role: 'raw', q: fresh(), ...(text !== undefined && { text }) })]
  }
  if (target.kind === 'qb') {
    walk.covered.add(site)
    if (target.role === 'client' && target.lib === 'knex') return knexStart(walk, target, args, site, frame)
    if (target.role === 'group') return groupCall(walk, target, target.via ?? '', args, site, frame)
    return problem(walk, target.lib, 'call', `Pabalu doesn't follow this ${libName(target.lib)} call`, site, frame)
  }
  if (target.kind === 'method' && target.receiver.kind === 'qb') {
    walk.covered.add(site)
    walk.usedQueryBuilder = true
    const base = target.receiver
    const name = target.name
    switch (base.role) {
      case 'client': return base.lib === 'knex' ? knexClient(walk, base, name, args, site, frame, observe) : kyselyClient(walk, base, name, args, site, frame, observe)
      case 'builder': return base.lib === 'knex' ? knexBuilder(walk, base, name, args, site, frame, observe) : kyselyBuilder(walk, base, name, args, site, frame, observe)
      case 'group': return groupCall(walk, base, name, args, site, frame)
      case 'tx': return kyselyTx(walk, base, name, args, site, frame, observe)
      case 'raw': return rawCall(walk, base, name, args, site, frame, observe)
      case 'schema': return schemaCall(walk, base, name, args, site, frame, observe)
      case 'noop': return [settle(frame, name === 'execute' || name === 'then' ? promise(frame, data) : base)]
    }
  }
}

/** `db.schema`, `db.fn`, `knex.migrate`, and the rest: a member read of a client or builder. */
export function queryMember(walk: Walker, base: QbValue, key: string | undefined, site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  if (base.role === 'group') return [settle(frame, { ...base, via: key ?? '[dynamic]' })]
  if (base.role === 'client' && (key === 'schema' || key === 'migrate' || key === 'seed')) return [settle(frame, { kind: 'qb', lib: base.lib, role: 'schema', q: fresh() })]
  if (base.role === 'client' && (key === 'fn' || key === 'dynamic')) return [settle(frame, { kind: 'qb', lib: base.lib, role: 'group', q: fresh() })]
  if (key === 'isTransaction' || key === 'client' || key === 'userParams' || key === 'executionPromise' || key === 'introspection' || key === 'name') return [settle(frame, data)]
  return [settle(frame, { kind: 'method', receiver: base, name: key ?? '[dynamic]' })]
}

/** A Knex builder runs when it is awaited; Kysely's run only through `execute`. */
export function runsWhenAwaited(value: Value): value is QbValue {
  return value.kind === 'qb' && value.lib === 'knex' && (value.role === 'builder' || value.role === 'raw' || value.role === 'schema')
}

/** Awaiting a Knex builder runs it and gives its rows. */
export function awaitQuery(walk: Walker, value: Value, frame: Frame, site?: Node): Frame[] {
  if (!runsWhenAwaited(value)) return [settle(frame, value)]
  return run(walk, value, frame, site ?? value.site)
}

function textOf(value: Value | undefined): string | undefined {
  const [one, ...more] = value ? alternatives(value) : []
  return !more.length && one?.kind === 'primitive' && typeof one.value === 'string' ? one.value : undefined
}

function problem(walk: Walker, lib: QueryLibrary, what: 'table' | 'call' | 'raw' | 'schema', reason: string, site: Node, frame: Frame): Frame[] {
  walk.reportData(site, code(lib, what), reason, frame)
  return [settle(frame, promise(frame, external))]
}

function catalog(walk: Walker): QueryCatalog | undefined {
  return walk.context.querybuilder
}

/** A table name as the code writes it: `users`, `users as u`, `public.users`, or a CTE. */
function tableNamed(walk: Walker, lib: QueryLibrary, text: string, ctes: Record<string, string[]>): { table?: string; reads: string[]; problems: string[] } {
  const name = text.trim().split(/\s+as\s+/i)[0].trim()
  if (Object.hasOwn(ctes, name)) return { reads: ctes[name], problems: [] }
  const tables = catalog(walk)?.tables
  const last = name.split('.').pop()!
  const names = lib === 'kysely' && catalog(walk)?.camelCase ? [snakeOf(name), snakeOf(last)] : [name, last]
  const key = names.map(keyOf).find(item => tables?.has(item))
  if (key) return { table: catalog(walk)!.label(key), reads: [], problems: [] }
  return { reads: [], problems: [`The table ${name} isn't in the schema Pabalu read`] }
}

/** Reads the tables an argument names or brings in: a table name, an alias object, a subquery, or a callback. */
function tablesOf(walk: Walker, lib: QueryLibrary, value: Value | undefined, q: QbState, site: Node, frame: Frame, then: (found: { table?: string; reads: string[]; problems: string[] }, path: Frame) => Frame[]): Frame[] {
  if (!value) return then({ reads: [], problems: [`Pabalu couldn't resolve the ${libName(lib)} table`] }, frame)
  return walk.dispatch(site, value, frame, (item, path) => {
    if (item.kind === 'primitive' && typeof item.value === 'string') return then(tableNamed(walk, lib, item.value, q.ctes), path)
    if (lib === 'knex' && item.kind === 'object') {
      const entries = [...properties(item, path).values()]
      const name = entries.length === 1 ? textOf(entries[0]) : undefined
      return then(name !== undefined ? tableNamed(walk, lib, name, q.ctes) : { reads: [], problems: [`Pabalu couldn't resolve the ${libName(lib)} table`] }, path)
    }
    if (item.kind === 'array' && lib === 'kysely' && !item.open) {
      const found = item.entries.map(entry => textOf(entry))
      if (found.every(name => name !== undefined)) {
        const each = found.map(name => tableNamed(walk, lib, name!, q.ctes))
        return then({ table: each[0]?.table, reads: each.flatMap((entry, i) => [...entry.reads, ...(i && entry.table ? [entry.table] : [])]), problems: each.flatMap(entry => entry.problems) }, path)
      }
    }
    if (item.kind === 'qb' || item.kind === 'fn') {
      return absorb(walk, lib, [item], site, path, (reads, problems, next) => then({ reads, problems }, next))
    }
    return then({ reads: [], problems: [`Pabalu couldn't resolve the ${libName(lib)} table`] }, path)
  })
}

/**
 * Subqueries, raw fragments and callbacks among a method's arguments: the tables they read and what Pabalu
 * couldn't follow. Callbacks run with a group, whose `this` is the group too (Knex's `function () { this.on(...) }`).
 */
function absorb(walk: Walker, lib: QueryLibrary, args: Value[], site: Node, frame: Frame, then: (reads: string[], problems: string[], path: Frame) => Frame[]): Frame[] {
  const reads: string[] = [], problems: string[] = []
  const take = (value: Value, depth = 0) => {
    for (const item of alternatives(value)) {
      if (item.kind === 'qb') {
        if (item.role === 'builder' || item.role === 'group') {
          if (item.q.table) reads.push(item.q.table)
          reads.push(...item.q.reads, ...(item.sink?.reads ?? []))
          problems.push(...item.q.problems, ...(item.sink?.problems ?? []))
        } else if (item.role === 'raw') {
          if (item.text === undefined) problems.push(`Pabalu couldn't read the ${libName(lib)} raw SQL`)
          else if (tableWords.test(item.text)) problems.push(`Pabalu doesn't follow ${libName(lib)} raw SQL that may name other tables`)
        }
      } else if (item.kind === 'fn') callbacks.push(item)
      else if (depth < 2 && item.kind === 'array') item.entries.forEach(entry => take(entry, depth + 1))
      else if (depth < 2 && item.kind === 'object') properties(item, frame).forEach(entry => take(entry, depth + 1))
    }
  }
  // Callbacks among the arguments, or in an array or object argument (Kysely's `select([..., eb => ...])`).
  const callbacks: Value[] = []
  for (const arg of args) take(arg)
  if (!callbacks.length) return then(reads, problems, frame)
  let paths: { frame: Frame; reads: string[]; problems: string[] }[] = [{ frame, reads, problems }]
  for (const callback of callbacks) {
    paths = paths.flatMap(({ frame: start, reads: before, problems: had }) => {
      if (start.kind !== 'next') return [{ frame: start, reads: before, problems: had }]
      const group: QbValue = { kind: 'qb', lib, role: 'group', q: fresh(), sink: { reads: [], problems: [] } }
      return walk.invoke(callback, [group], site, start, false, group).map(done => {
        const extra: string[] = [...group.sink!.reads], trouble: string[] = [...group.sink!.problems]
        if (done.kind === 'next' || done.kind === 'return') {
          for (const item of alternatives(done.value)) if (item.kind === 'qb' && item !== group && (item.role === 'builder' || item.role === 'raw' || item.role === 'group')) {
            if (item.role === 'raw') { if (item.text === undefined || tableWords.test(item.text)) trouble.push(`Pabalu doesn't follow ${libName(lib)} raw SQL that may name other tables`) }
            else { if (item.q.table) extra.push(item.q.table); extra.push(...item.q.reads, ...(item.sink?.reads ?? [])); trouble.push(...item.q.problems, ...(item.sink?.problems ?? [])) }
          }
        }
        return { frame: done.kind === 'return' ? settle({ ...done, kind: 'next' }, data) : done, reads: [...before, ...extra], problems: [...had, ...trouble] }
      })
    })
  }
  return paths.flatMap(({ frame: path, reads: found, problems: trouble }) => path.kind === 'next' ? then(found, trouble, path) : [path])
}

/** A method on a group: anything is allowed, but a table it names is read by the outer builder. */
function groupCall(walk: Walker, base: QbValue, name: string, args: Value[], site: Node, frame: Frame): Frame[] {
  const sink = base.sink
  const keep = (reads: string[], problems: string[], path: Frame) => {
    if (sink) { sink.reads.push(...reads); sink.problems.push(...problems) }
    else if (reads.length || problems.length) walk.reportData(site, code(base.lib, 'call'), `Pabalu doesn't follow this ${libName(base.lib)} expression`, path)
    const { via: _, ...plain } = base
    return [settle(path, plain)]
  }
  // Kysely's expression builder starts a whole subquery; it is read where it is used.
  if (base.lib === 'kysely' && name in kyselyStarts) return kyselyClient(walk, { kind: 'qb', lib: 'kysely', role: 'client', q: fresh() }, name, args, site, frame, false)
  if (name === 'from' || name === 'table' || name === 'into' || knexJoins.has(name) || kyselyJoins.has(name) || name === 'selectFrom') {
    return tablesOf(walk, base.lib, args[0], base.q, site, frame, (found, path) => absorb(walk, base.lib, args.slice(1), site, path, (reads, problems, next) =>
      keep([...(found.table ? [found.table] : []), ...found.reads, ...reads], [...found.problems, ...problems], next)))
  }
  if (knexRaw.has(name)) return absorb(walk, base.lib, [rawArg(args[0])], site, frame, (reads, problems, next) => keep(reads, problems, next))
  return absorb(walk, base.lib, args, site, frame, keep)
}

const rawArg = (value: Value | undefined): QbValue => ({ kind: 'qb', lib: 'knex', role: 'raw', q: fresh(), ...(textOf(value) !== undefined && { text: textOf(value) }) })

// --- Knex ---

/** `knex('users')`, `trx('users')`. */
function knexStart(walk: Walker, client: QbValue, args: Value[], site: Node, frame: Frame): Frame[] {
  walk.usedQueryBuilder = true
  if (!args.length) return [settle(frame, builder('knex', fresh(client.q.ctes), site))]
  return tablesOf(walk, 'knex', args[0], client.q, site, frame, (found, path) =>
    [settle(path, builder('knex', merge({ ...fresh(client.q.ctes), table: found.table }, found.reads, found.problems), site))])
}

function knexClient(walk: Walker, client: QbValue, name: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  if (name === 'transaction') {
    const body = args.find(arg => alternatives(arg).every(item => item.kind === 'fn'))
    const trx: QbValue = { kind: 'qb', lib: 'knex', role: 'client', q: fresh() }
    if (!body) return [settle(frame, promise(frame, trx))]
    return walk.invoke(body, [trx], site, frame, observe).map(path => settle({ ...path, kind: path.kind === 'throw' ? 'throw' : 'next' }, promise(path, path.value, path.kind === 'throw')))
  }
  if (name === 'raw') return [settle(frame, rawArg(args[0]))]
  if (name === 'ref') return [settle(frame, { kind: 'qb', lib: 'knex', role: 'raw', q: fresh(), text: '' })]
  if (name === 'commit' || name === 'rollback' || name === 'savepoint' || name === 'destroy' || name === 'initialize' || name === 'isCompleted' || name === 'setMaxListeners') return [settle(frame, promise(frame, data))]
  if (name === 'withUserParams') return [settle(frame, client)]
  if (name === 'batchInsert') {
    return tablesOf(walk, 'knex', args[0], client.q, site, frame, (found, path) => run(walk, builder('knex', merge({ ...fresh(), table: found.table, op: 'create' }, found.reads, found.problems), site), path, site)
      .map(done => done.kind === 'next' ? settle(done, promise(done, data)) : settle({ ...done, kind: 'next' }, promise(done, done.value, true))))
  }
  if (name === 'with' || name === 'withRecursive' || name === 'withMaterialized' || name === 'withNotMaterialized') return knexWith(walk, builder('knex', fresh(client.q.ctes), site), args, site, frame)
  if (knexChain.has(name) || knexJoins.has(name) || knexRaw.has(name) || name in knexOps || name === 'from' || name === 'table' || name === 'into' || name === 'queryBuilder') {
    const start = builder('knex', fresh(client.q.ctes), site)
    return name === 'queryBuilder' ? [settle(frame, start)] : knexBuilder(walk, start, name, args, site, frame, observe)
  }
  return problem(walk, 'knex', 'call', `Pabalu doesn't follow the Knex method ${name}`, site, frame)
}

function knexWith(walk: Walker, base: QbValue, args: Value[], site: Node, frame: Frame): Frame[] {
  const name = textOf(args[0])
  return absorb(walk, 'knex', args.slice(1), site, frame, (reads, problems, path) => {
    if (name === undefined) return [settle(path, fromState(base, merge(base.q, reads, [...problems, "Pabalu couldn't resolve the Knex CTE name"])))]
    return [settle(path, fromState(base, { ...merge(base.q, [], problems), ctes: { ...base.q.ctes, [name]: reads } }))]
  })
}

function knexBuilder(walk: Walker, base: QbValue, name: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  const q = base.q
  const next = (change: Partial<QbState>, path = frame): Frame[] => {
    // A Knex builder changes in place: a dropped result still changes what it runs.
    if (knexChanges.has(name) && Node.isExpressionStatement(site.getParent())) {
      walk.reportData(site, code('knex', 'call'), 'A Knex query is changed in place here, so Pabalu may miss what it runs', path)
    }
    return [settle(path, { ...fromState(base, change), site })]
  }
  if (knexRuns.has(name)) {
    return run(walk, base, frame, site).flatMap(path => {
      const result = promise(path, path.value, path.kind === 'throw')
      const start = settle({ ...path, kind: 'next' }, result)
      return name === 'then' || name === 'catch' || name === 'finally' ? walk.invoke({ kind: 'method', receiver: result, name }, args, site, start, observe) : [start]
    })
  }
  if (knexQuiet.has(name)) return [settle(frame, data)]
  if (name === 'clone') return [settle(frame, base)]
  if (name === 'modify') {
    const [fn, ...rest] = args
    if (!fn) return next({})
    return walk.invoke(fn, [base, ...rest], site, frame, false, base).map(path => path.kind === 'return' ? settle({ ...path, kind: 'next' }, base) : path.kind === 'next' ? settle(path, base) : path)
  }
  if (name === 'from' || name === 'table' || name === 'into') {
    return tablesOf(walk, 'knex', args[0], q, site, frame, (found, path) => next({ ...merge(q, found.reads, found.problems), table: found.table ?? q.table }, path))
  }
  if (knexJoins.has(name)) {
    return tablesOf(walk, 'knex', args[0], q, site, frame, (found, path) => absorb(walk, 'knex', args.slice(1), site, path, (reads, problems, after) =>
      next(merge(q, [...(found.table ? [found.table] : []), ...found.reads, ...reads], [...found.problems, ...problems]), after)))
  }
  if (name === 'with' || name === 'withRecursive' || name === 'withMaterialized' || name === 'withNotMaterialized') return knexWith(walk, base, args, site, frame)
  if (knexRaw.has(name)) {
    if (name === 'fromRaw' || name === 'joinRaw') return next(merge(q, [], [`Pabalu doesn't follow Knex ${name}`]))
    return absorb(walk, 'knex', [rawArg(args[0]), ...args.slice(1)], site, frame, (reads, problems, path) => next(merge(q, reads, problems), path))
  }
  if (name === 'onConflict') return next({ conflict: true })
  if (name === 'merge' && q.conflict) return absorb(walk, 'knex', args, site, frame, (reads, problems, path) => next({ ...merge(q, reads, problems), op: 'upsert', conflict: false }, path))
  if (name === 'ignore' && q.conflict) return next({ attempt: true, conflict: false })
  if (name in knexOps) {
    const op = knexOps[name]
    return absorb(walk, 'knex', args, site, frame, (reads, problems, path) => next({ ...merge(q, reads, problems), op: q.op === 'create' && op === 'upsert' ? 'upsert' : op }, path))
  }
  if (knexChain.has(name)) return absorb(walk, 'knex', args, site, frame, (reads, problems, path) => next(merge(q, reads, problems), path))
  return next(merge(q, [], [`Pabalu doesn't follow the Knex method ${name}`]))
}

// --- Kysely ---

function kyselyClient(walk: Walker, client: QbValue, name: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  walk.usedQueryBuilder = true
  if (name in kyselyStarts) {
    return tablesOf(walk, 'kysely', args[0], client.q, site, frame, (found, path) =>
      [settle(path, builder('kysely', merge({ ...fresh(client.q.ctes), op: kyselyStarts[name], table: found.table }, found.reads, found.problems), site))])
  }
  if (name === 'selectNoFrom') return absorb(walk, 'kysely', args, site, frame, (reads, problems, path) => [settle(path, builder('kysely', merge({ ...fresh(client.q.ctes), op: 'select', noFrom: true }, reads, problems), site))])
  if (name === 'with' || name === 'withRecursive' || name === 'withMaterialized' || name === 'withNotMaterialized') {
    const cte = textOf(args[0])?.split('(')[0].trim()
    // The callback gets a query creator: the client, with the CTEs so far.
    const body = args[1]
    if (!body) return problem(walk, 'kysely', 'call', "Pabalu couldn't resolve the Kysely CTE", site, frame)
    return walk.dispatch(site, body, frame, (item, path) => {
      const finish = (value: Value, done: Frame) => {
        const reads: string[] = [], problems: string[] = []
        for (const one of alternatives(value)) if (one.kind === 'qb' && one.role === 'builder') { if (one.q.table) reads.push(one.q.table); reads.push(...one.q.reads); problems.push(...one.q.problems) }
        if (!reads.length && !problems.length) problems.push("Pabalu couldn't resolve the Kysely CTE")
        if (cte === undefined) problems.push("Pabalu couldn't resolve the Kysely CTE name")
        return [settle(done, { ...client, q: { ...merge(client.q, [], problems), ctes: cte === undefined ? client.q.ctes : { ...client.q.ctes, [cte]: reads } } })]
      }
      if (item.kind !== 'fn') return finish(item, path)
      return walk.invoke(item, [{ ...client, q: fresh(client.q.ctes) }], site, path, false).flatMap(done =>
        done.kind === 'next' || done.kind === 'return' ? finish(done.value, { ...done, kind: 'next' }) : [done])
    })
  }
  if (name === 'transaction' || name === 'connection') return [settle(frame, { kind: 'qb', lib: 'kysely', role: 'tx', q: fresh() })]
  if (name === 'startTransaction') return [settle(frame, { kind: 'qb', lib: 'kysely', role: 'tx', q: { ...fresh(), op: 'select' } })]
  if (name === 'withSchema' || name === 'withPlugin' || name === 'withoutPlugins' || name === 'withTables') return [settle(frame, client)]
  if (name === 'destroy') return [settle(frame, promise(frame, data))]
  if (name === 'getExecutor') return [settle(frame, data)]
  if (name === 'commit' || name === 'rollback' || name === 'savepoint' || name === 'releaseSavepoint' || name === 'rollbackToSavepoint') return [settle(frame, { kind: 'qb', lib: 'kysely', role: 'noop', q: fresh() })]
  if (name === 'executeQuery') { walk.rawSqlCovered.add(site); return problem(walk, 'kysely', 'raw', "Pabalu doesn't follow Kysely raw SQL", site, frame) }
  return problem(walk, 'kysely', 'call', `Pabalu doesn't follow the Kysely method ${name}`, site, frame)
}

/** `db.transaction()` and `db.connection()`: `execute(fn)` runs `fn` with a client. `startTransaction()` gives one. */
function kyselyTx(walk: Walker, base: QbValue, name: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  if (name === 'setIsolationLevel' || name === 'setAccessMode') return [settle(frame, base)]
  const trx: QbValue = { kind: 'qb', lib: 'kysely', role: 'client', q: fresh() }
  if (name === 'execute' && base.q.op === 'select') return [settle(frame, promise(frame, trx))]
  if (name === 'execute') {
    const body = args[0]
    if (!body || !alternatives(body).every(item => item.kind === 'fn')) return problem(walk, 'kysely', 'call', "Pabalu couldn't resolve the Kysely transaction body", site, frame)
    return walk.invoke(body, [trx], site, frame, observe).map(path => settle({ ...path, kind: path.kind === 'throw' ? 'throw' : 'next' }, promise(path, path.value, path.kind === 'throw')))
  }
  return problem(walk, 'kysely', 'call', `Pabalu doesn't follow the Kysely method ${name}`, site, frame)
}

function kyselyBuilder(walk: Walker, base: QbValue, name: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  const q = base.q
  const next = (change: Partial<QbState>, path = frame): Frame[] => [settle(path, { ...fromState(base, change), site })]
  if (kyselyRuns.has(name)) return run(walk, base, frame, site).map(path => settle({ ...path, kind: 'next' }, promise(path, path.value, path.kind === 'throw')))
  if (kyselyQuiet.has(name)) return [settle(frame, name === 'explain' ? promise(frame, data) : data)]
  if (name === '$if' || name === '$call') {
    const fn = name === '$if' ? args[1] : args[0]
    if (!fn) return next(merge(q, [], [`Pabalu couldn't resolve the Kysely ${name} callback`]))
    return walk.invoke(fn, [base], site, frame, false, base).map(path => {
      if (path.kind !== 'next' && path.kind !== 'return') return path
      const result = path.value
      const value: Value = name === '$if' ? { kind: 'alternatives', items: [base, ...alternatives(result).filter(item => item !== base)] } : result
      return settle({ ...path, kind: 'next' }, alternatives(value).length === 1 ? alternatives(value)[0] : value)
    })
  }
  if (kyselyJoins.has(name)) {
    return tablesOf(walk, 'kysely', args[0], q, site, frame, (found, path) => absorb(walk, 'kysely', args.slice(1), site, path, (reads, problems, after) =>
      next(merge(q, [...(found.table ? [found.table] : []), ...found.reads, ...reads], [...found.problems, ...problems]), after)))
  }
  if (name === 'onConflict') {
    const callback = alternatives(args[0] ?? external).find(item => item.kind === 'fn')
    const nothing = callback?.kind === 'fn' && /\bdoNothing\s*\(/.test(callback.node.getText()) && !/\bdoUpdateSet\s*\(/.test(callback.node.getText())
    if (!callback) return next(merge(q, [], ["Pabalu couldn't resolve the Kysely onConflict callback"]))
    return absorb(walk, 'kysely', args, site, frame, (reads, problems, path) => next({ ...merge(q, reads, problems), ...(nothing ? { attempt: true } : { op: 'upsert' }) }, path))
  }
  if (name === 'onDuplicateKeyUpdate') return absorb(walk, 'kysely', args, site, frame, (reads, problems, path) => next({ ...merge(q, reads, problems), op: 'upsert' }, path))
  if (name === 'ignore' || name === 'orIgnore') return next({ attempt: true })
  if (kyselyChain.has(name)) return absorb(walk, 'kysely', args, site, frame, (reads, problems, path) => next(merge(q, reads, problems), path))
  return next(merge(q, [], [`Pabalu doesn't follow the Kysely method ${name}`]))
}

// --- Raw SQL and schema changes ---

function rawCall(walk: Walker, base: QbValue, name: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  if (base.lib === 'kysely' && name === 'execute') { walk.rawSqlCovered.add(site); return problem(walk, 'kysely', 'raw', "Pabalu doesn't follow Kysely raw SQL", site, frame) }
  if (base.lib === 'knex' && knexRuns.has(name)) {
    return run(walk, base, frame, site).flatMap(path => {
      const result = promise(path, path.value, path.kind === 'throw')
      const start = settle({ ...path, kind: 'next' }, result)
      return name === 'then' || name === 'catch' || name === 'finally' ? walk.invoke({ kind: 'method', receiver: result, name }, args, site, start, observe) : [start]
    })
  }
  if (name === 'toSQL' || name === 'toString' || name === 'compile' || name === 'toOperationNode') return [settle(frame, data)]
  // `.as()`, `.wrap()`, `$castTo` and the like keep the fragment.
  return [settle(frame, base)]
}

function schemaCall(walk: Walker, base: QbValue, name: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  if (name === 'hasTable' || name === 'hasColumn') return [settle(frame, promise(frame, data))]
  if (name === 'execute' || (base.lib === 'knex' && knexRuns.has(name))) {
    return run(walk, base, frame, site).flatMap(path => {
      const result = promise(path, path.value, path.kind === 'throw')
      const start = settle({ ...path, kind: 'next' }, result)
      return name === 'then' || name === 'catch' || name === 'finally' ? walk.invoke({ kind: 'method', receiver: result, name }, args, site, start, observe) : [start]
    })
  }
  return [settle(frame, base)]
}

// --- Running a query ---

/** Records what a builder does when it runs. The value of each path is the query's result. */
function run(walk: Walker, value: QbValue, frame: Frame, site: Node | undefined): Frame[] {
  const at = site ?? value.site!
  walk.usedQueryBuilder = true
  const failure = frame.capture && clone(frame, { kind: 'throw', value: external, edge: 'query failed' })
  const done = failure ? [settle(frame, data), failure] : [settle(frame, data)]
  const name = libName(value.lib)
  if (value.role === 'raw') {
    walk.rawSqlCovered.add(at)
    walk.reportData(at, code(value.lib, 'raw'), `Pabalu doesn't follow ${name} raw SQL`, frame)
    return done
  }
  if (value.role === 'schema') {
    walk.reportData(at, code(value.lib, 'schema'), `Pabalu doesn't follow ${name} schema changes or migrations run by the app`, frame)
    return done
  }
  const book = catalog(walk)
  if (!book?.tables.size) {
    walk.reportData(at, 'querybuilder.no-schema' as CauseCode, `No ${name} tables were found in migrations${value.lib === 'kysely' ? ' or a DB type' : ''}, so Pabalu cannot check table effects`, frame)
    return done
  }
  const q = value.q
  const problems = [...q.problems]
  if (q.conflict) problems.push(`Pabalu couldn't tell what this ${name} onConflict does`)
  if (!q.table && !q.noFrom && !(q.reads.length && (q.op ?? 'select') === 'select')) {
    if (!problems.some(item => /table/.test(item))) problems.push(`Pabalu couldn't resolve the ${name} table`)
  }
  const op = q.op ?? 'select'
  const touched = [...(q.table ? [q.table] : []), ...q.reads]
  const byLabel = new Map([...book.tables.values()].map(table => [book.label(table.key), table]))
  for (const model of touched) {
    const table = byLabel.get(model)
    if (table?.uncertain) problems.push(`The table ${table.name} may have changed in a schema change Pabalu can't read (${table.uncertain.file}:${table.uncertain.line})`)
  }
  if (q.table && op !== 'select') {
    walk.flow.write(at, q.table, op, frame, undefined, q.attempt ? { attempt: true } : {})
    if (op === 'delete') for (const { model, op: change } of cascades(book, byLabel.get(q.table)?.key)) walk.flow.write(at, model, change, frame, undefined, { via: 'cascade' })
  } else if (q.table) walk.flow.read(at, q.table, 'select', frame)
  for (const model of new Set(q.reads)) if (model !== q.table || op !== 'select') walk.flow.read(at, model, 'select', frame)
  const unique = [...new Set(problems)]
  if (unique.length) walk.reportData(at, unique.some(item => /table/.test(item)) ? code(value.lib, 'table') : code(value.lib, 'call'), unique.join('. '), frame)
  return done
}

/** The rows a delete changes in other tables through `ON DELETE` rules, as the SQL reader shows them. */
function cascades(book: QueryCatalog, key: string | undefined): { model: string; op: 'delete' | 'update' }[] {
  const found: { model: string; op: 'delete' | 'update' }[] = []
  if (!key) return found
  const seen = new Set([key])
  const queue = [key]
  while (queue.length) {
    const current = queue.shift()!
    for (const link of book.foreignKeys) {
      if (link.to !== current || !book.tables.has(link.from)) continue
      const rule = link.onDelete.toUpperCase()
      if (rule === 'CASCADE') {
        if (!found.some(item => item.model === book.label(link.from) && item.op === 'delete')) found.push({ model: book.label(link.from), op: 'delete' })
        if (!seen.has(link.from)) { seen.add(link.from); queue.push(link.from) }
      } else if (rule === 'SET NULL' || rule === 'SET DEFAULT') {
        if (!found.some(item => item.model === book.label(link.from) && item.op === 'update')) found.push({ model: book.label(link.from), op: 'update' })
      }
    }
  }
  return found
}
