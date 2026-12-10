import type { Node } from 'ts-morph'
import { location } from '../project/compiler.js'
import { sqlFactory } from '../project/stack.js'
import type { QueryEffects } from '../supabase/effects.js'
import { alternatives, capabilities, clone, external, promise, properties, settle, type Frame, type Value } from './values.js'
import type { Walker } from './walker.js'

type Client = Extract<Value, { kind: 'sql' }>

/** Methods that send the SQL in their first argument. */
const sends = new Set(['query', 'execute', 'run', 'get', 'all', 'each', 'exec', 'executeMultiple'])
/** A prepared statement runs on these. */
const runs = new Set(['run', 'get', 'all', 'iterate', 'each', 'values'])
/** Statement builders that keep the statement. */
const keeps = new Set(['pluck', 'raw', 'expand', 'bind', 'columns', 'safeIntegers', 'reset'])
const callbackReason = "Pabalu doesn't follow SQL callbacks, which may run more effects"

const hasFunction = (args: Value[]) => args.some(arg => alternatives(arg).some(item => item.kind === 'fn'))

/** A call or `new` of a client factory from one of the six packages. */
export function sqlConstruct(walk: Walker, target: Extract<Value, { kind: 'external' }>, args: Value[], site: Node, frame: Frame, construct: boolean): Frame[] | undefined {
  const factory = sqlFactory(target.module, target.name, construct)
  if (!factory) return
  walk.covered.add(site)
  if (factory === 'verbose') return [settle(frame, { kind: 'external', module: target.module!, name: '*' })]
  // `open({ driver: sqlite3.Database })` hands the driver class over; that is not a data capability.
  if (target.module !== 'sqlite' && args.some(arg => capabilities(arg, frame))) walk.reportData(site, 'sql.call', 'SQL client options may use another data capability', frame)
  const client: Client = { kind: 'sql', dialect: factory.dialect, style: factory.style, role: 'client' }
  return [settle(frame, factory.opens === 'promise' ? promise(frame, client) : client)]
}

/** The SQL text of an argument: a string, or libsql's and mysql2's `{ sql }` object. Alternatives are walked one by one. */
function texts(walk: Walker, site: Node, value: Value | undefined, frame: Frame, then: (text: string | undefined, path: Frame) => Frame[]): Frame[] {
  return walk.dispatch(site, value ?? external, frame, (item, path) => {
    if (item.kind === 'object') {
      const inner = properties(item, path).get('sql')
      return inner ? texts(walk, site, inner, path, then) : then(undefined, path)
    }
    if (item.kind === 'primitive' && item.sqlOrigin) walk.rawSqlCovered.add(item.sqlOrigin)
    return then(item.kind === 'primitive' && typeof item.value === 'string' ? item.value : undefined, path)
  })
}

/** Records what a query does and gives its result in the package's own shape. */
function finish(walk: Walker, client: Client, effects: QueryEffects, site: Node, frame: Frame, callbacks: boolean): Frame[] {
  const failure = frame.capture && clone(frame, { kind: 'throw', value: external, edge: 'query failed' })
  const where = location(site)
  for (const model of effects.directReads) walk.flow.read(site, model, 'select', frame)
  for (const { table, op } of effects.directWrites) walk.flow.write(site, table, op, frame, undefined, { postgres: true })
  for (const { table, op, via } of effects.writes) walk.flow.write(site, table, op, frame, undefined, { via })
  const reasons = effects.problems.map(problem => problem.reason + (problem.file && (problem.file !== where.file || problem.line !== where.line) ? ` (${problem.file}:${problem.line})` : ''))
  if (reasons.length) walk.reportData(site, 'sql.statement', reasons.join('. '), frame)
  if (callbacks) walk.reportData(site, 'sql.call', callbackReason, frame)
  const paths = failure ? [settle(frame, external), failure] : [settle(frame, external)]
  return client.style === 'sync' ? paths : paths.map(path => settle({ ...path, kind: 'next' }, promise(path, external, path.kind === 'throw')))
}

function unresolved(walk: Walker, client: Client, site: Node, frame: Frame): Frame[] {
  walk.reportData(site, 'sql.text', "Pabalu couldn't resolve the SQL text", frame)
  return client.style === 'sync' ? [settle(frame, external)] : [settle(frame, promise(frame, external))]
}

function catalogOf(walk: Walker, client: Client) {
  walk.usedSql = true
  return walk.context.sql?.[client.dialect]
}

const noOp = (client: Client, frame: Frame): Frame[] => [settle(frame, client.style === 'sync' ? external : promise(frame, external))]

/** A method on a SQL client or a prepared statement. */
export function sqlCall(walk: Walker, client: Client, method: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  walk.covered.add(site)
  walk.rawSqlCovered.add(site)
  const catalog = catalogOf(walk, client)
  const callbacks = hasFunction(args.slice(1))
  if (client.role === 'statement') {
    if (keeps.has(method)) return [settle(frame, client)]
    if (runs.has(method) && client.effects) return finish(walk, client, client.effects, site, frame, callbacks)
    if (method === 'finalize') return noOp(client, frame)
    walk.reportData(site, 'sql.call', 'Unresolved SQL statement method may read or write data', frame)
    return [settle(frame, external)]
  }
  if (!catalog) {
    walk.reportData(site, 'sql.no-migrations', 'No SQL migrations were found, so Pabalu cannot check table effects', frame)
    return [settle(frame, external)]
  }
  if (sends.has(method) && args.length) {
    return texts(walk, site, args[0], frame, (text, path) => text === undefined ? unresolved(walk, client, site, path)
      : finish(walk, client, catalog.query(text, location(site)), site, path, callbacks))
  }
  if (method === 'prepare' && args.length) {
    return texts(walk, site, args[0], frame, (text, path) => {
      if (text === undefined) return unresolved(walk, client, site, path)
      const statement: Client = { ...client, role: 'statement', effects: catalog.query(text, location(site)) }
      return [settle(path, client.style === 'promise' ? promise(path, statement) : statement)]
    })
  }
  if (method === 'batch' && args[0]) return batch(walk, client, catalog, args[0], site, frame)
  if (method === 'transaction') {
    const [first] = args
    if (first && alternatives(first).every(item => item.kind === 'fn')) {
      // better-sqlite3 gives back a function that runs the body; PlanetScale runs it with a transaction client at once.
      if (client.style === 'sync') return [settle(frame, first)]
      return walk.invoke(first, [client], site, frame, observe).map(path => settle({ ...path, kind: path.kind === 'throw' ? 'throw' : 'next' }, promise(path, path.value, path.kind === 'throw')))
    }
    return [settle(frame, promise(frame, client))]
  }
  if (method === 'serialize' || method === 'parallelize') {
    const [body] = args
    return body && alternatives(body).every(item => item.kind === 'fn') ? walk.invoke(body, [], site, frame, observe).map(path => settle({ ...path, kind: path.kind }, client)) : [settle(frame, client)]
  }
  if (callbacks) {
    walk.reportData(site, 'sql.call', callbackReason, frame)
    return [settle(frame, external)]
  }
  if (method === 'getConnection') return [settle(frame, client.style === 'promise' ? promise(frame, client) : external)]
  if (method === 'promise') return [settle(frame, { ...client, style: 'promise' })]
  if (method === 'connection') return [settle(frame, client)]
  if (['connect', 'close', 'end', 'release', 'destroy', 'ping', 'on', 'once', 'off', 'pragma', 'configure', 'loadExtension', 'function', 'aggregate', 'escape', 'escapeId', 'format',
    'commit', 'rollback', 'beginTransaction', 'open', 'unsafeMode', 'defaultSafeIntegers', 'interrupt', 'sync', 'migrate', 'getDatabaseInstance'].includes(method)) {
    return method === 'migrate' ? unsupported(walk, site, frame) : noOp(client, frame)
  }
  return unsupported(walk, site, frame)
}

function unsupported(walk: Walker, site: Node, frame: Frame): Frame[] {
  walk.reportData(site, 'sql.call', 'Unresolved SQL client method may read or write data', frame)
  return [settle(frame, external)]
}

/** libsql's `batch([...])`: each entry is a string or `{ sql }`. They all run, so their effects are the union. */
function batch(walk: Walker, client: Client, catalog: NonNullable<ReturnType<typeof catalogOf>>, list: Value, site: Node, frame: Frame): Frame[] {
  const single = alternatives(list)
  if (single.length !== 1 || single[0].kind !== 'array' || single[0].open) return unresolved(walk, client, site, frame)
  const merged: QueryEffects = { reads: [], writes: [], problems: [], directReads: [], directWrites: [] }
  const entries = single[0].entries
  const found: (string | undefined)[] = entries.map(entry => {
    const item = alternatives(entry)
    if (item.length !== 1) return
    const value = item[0].kind === 'object' ? alternatives(properties(item[0], frame).get('sql') ?? external)[0] : item[0]
    return value.kind === 'primitive' && typeof value.value === 'string' ? value.value : undefined
  })
  if (found.some(text => text === undefined)) return unresolved(walk, client, site, frame)
  for (const text of found as string[]) {
    const effects = catalog.query(text, location(site))
    merged.directReads.push(...effects.directReads.filter(name => !merged.directReads.includes(name)))
    merged.directWrites.push(...effects.directWrites)
    merged.writes.push(...effects.writes)
    merged.problems.push(...effects.problems.filter(problem => !merged.problems.some(item => item.reason === problem.reason)))
  }
  return finish(walk, client, merged, site, frame, false)
}
