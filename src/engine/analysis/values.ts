import { Node } from 'ts-morph'
import { references } from '../project/syntax.js'
import { postgresFactory } from '../project/stack.js'
import { factoryExport } from '../project/supabase.js'
import type { FunctionNode } from '../project/syntax.js'

export type Value =
  | { kind: 'unknown' }
  | { kind: 'unbound' }
  | { kind: 'alternatives'; items: Value[] }
  | { kind: 'external'; module?: string; name?: string; risk?: boolean; auth?: { key: string; config: Value }; request?: Value }
  | { kind: 'builtin'; name: string }
  | { kind: 'primitive'; value: string | number | boolean | null | undefined; sqlOrigin?: Node }
  | { kind: 'data'; family?: 'string' | 'number' | 'boolean' | 'date' | 'regexp' }
  | { kind: 'typed'; node: Node; type?: import('ts-morph').Type }
  | { kind: 'fn'; node: FunctionNode; receiver?: Value; bound?: Value[]; closure?: Map<Node, Value> }
  | { kind: 'class'; node: import('ts-morph').ClassDeclaration | import('ts-morph').ClassExpression }
  | { kind: 'object'; props: Map<string, Value>; setters?: Map<string, Value>; open?: boolean }
  | { kind: 'array'; entries: Value[]; open?: boolean }
  | { kind: 'jsx'; site: Node; target?: Value; react?: string; props: Map<string, Value>; children: Value[]; open: boolean }
  | { kind: 'namespace'; node: import('ts-morph').SourceFile }
  | { kind: 'client' }
  | { kind: 'drizzle'; sqlite: boolean; transaction?: boolean; schema?: Value; ctes?: Value[] }
  | { kind: 'drizzle-relations'; client: Extract<Value,{kind:'drizzle'}> }
  | { kind: 'drizzle-relational'; model?: string; sqlite: boolean }
  | { kind: 'drizzle-cte-name' }
  | { kind: 'drizzle-cte'; query: import('../drizzle/queries.js').Builder }
  | { kind: 'drizzle-sql' }
  | { kind: 'drizzle-table'; model: string }
  | import('../drizzle/queries.js').Builder
  | { kind: 'drizzle-expression'; queries: import('../drizzle/queries.js').Builder[] }
  | { kind: 'delegate'; model?: string }
  | { kind: 'operation'; model?: string; name: string; client?: boolean }
  | { kind: 'map' }
  | { kind: 'cache'; name: string }
  | { kind: 'postgres'; mode: 'pool' | 'client' | 'http' }
  | { kind: 'postgres-query'; site: Node; effects: import('../supabase/effects.js').QueryEffects }
  /** A MySQL or SQLite client, or one of its prepared statements. `style` is how the package answers: a promise, a callback or at once. */
  /** A TypeORM data source, entity manager, repository or query builder. */
  | { kind: 'typeorm'; role: 'source' | 'manager' | 'repo' | 'qb'; entity?: string; qb?: { mode: 'unset' | 'select' | 'insert' | 'update' | 'delete'; main?: string; aliases: Record<string, string>; joined: string[]; upsert?: boolean } }
  /** A Sequelize instance (`db`), `db.models`, a model, a row it returned or built, or a transaction. */
  | { kind: 'sequelize'; role: 'db' | 'models' | 'model' | 'instance' | 'transaction'; model?: string; origin?: 'new' | 'read' }
  /** A Knex or Kysely client, builder, transaction, raw fragment or callback group. */
  | import('../querybuilder/client.js').QbValue
  | { kind: 'sql'; dialect: 'mysql' | 'sqlite'; style: 'callback' | 'promise' | 'sync'; role: 'client' | 'statement'; effects?: import('../supabase/effects.js').QueryEffects }
  | { kind: 'supabase'; ref: import('./supabase.js').Ref }
  | { kind: 'firestore'; transaction?: boolean }
  | { kind: 'firestore-ref'; path?: string[]; doc: boolean; group?: string; site: Node }
  // Its queued writes live in `frame.objects`, so each path keeps its own queue.
  | { kind: 'firestore-batch'; site: Node }
  // MongoDB: a client, a database (or a Mongoose connection), `mongoose.models`, a Mongoose model
  // (`model` is the name shown; `lookup` the name asked for when it can't be resolved), a driver collection
  // (`model` is the name shown, when known), a query or cursor that reads when it runs, a document, a session.
  | { kind: 'mongo-client' }
  | { kind: 'mongo-db'; connection?: boolean }
  | { kind: 'mongo-models' }
  | { kind: 'mongo-model'; model?: string; lookup?: string; site: Node }
  | { kind: 'mongo-collection'; model?: string; name?: string; site: Node }
  // A query or cursor reads `model` (unless `read` is false: a Mongoose write query) and the models in `populate` and
  // `lookups` when it runs, and reports `problems` there. `docs` says what a Mongoose query resolves to without `lean()`.
  | { kind: 'mongo-query'; model?: string; op?: string; mongoose: boolean; one: boolean; read: boolean; write?: 'update' | 'upsert' | 'delete'; doc?: Value; docs?: 'one' | 'many'; populate: string[]; lookups: string[]; problems: string[]; site: Node }
  | { kind: 'mongo-cursor'; model?: string; one: boolean; lookups: string[]; problems: string[]; site: Node }
  | { kind: 'mongo-doc'; model: string; origin: 'new' | 'read' | 'unknown' }
  | { kind: 'mongo-session' }
  // The `next` a Mongoose middleware function is given.
  | { kind: 'mongo-next' }
  | { kind: 'method'; receiver: Value; name: string }
  | { kind: 'promise'; value: Value; rejected?: boolean; terminator?: string; writes: ReadonlySet<string> }

export const unbound: Value = { kind: 'unbound' }
export const unknown: Value = { kind: 'unknown' }
export const data: Value = { kind:'data' }
export const external: Value = { kind: 'external' }
export const client: Value = { kind: 'client' }
export const primitive = (value: Extract<Value, { kind: 'primitive' }>['value'], sqlOrigin?: Node): Value => ({ kind: 'primitive', value, ...(sqlOrigin && { sqlOrigin }) })
export const empty = primitive(undefined)

export interface Frame {
  kind: 'next' | 'return' | 'throw' | 'terminate' | 'break' | 'continue' | 'diverge'
  label?: string
  value: Value
  env: Map<Node, Value>
  globals: Map<string, Value>
  objects: Map<Value, Map<string, Value>>
  writes: Set<string>
  mayWrites: Set<string>
  predecessors: Map<string, { from: string; label?: string }>
  edge?: string
  capture: boolean
  receiver?: Value
  stack: Node[]
  displayFrames?: import('../../shared/index.js').CallFrame[]
  /** MongoDB queries and cursors already run on this path. Replaced, never changed in place, so paths can share it. */
  ran?: ReadonlySet<Value>
}

export function clone(frame: Frame, patch: Partial<Frame> = {}): Frame {
  return { ...frame, env: new Map(frame.env), globals: new Map(frame.globals), objects: new Map(frame.objects), writes: new Set(frame.writes), mayWrites: new Set(frame.mayWrites), ...patch }
}

export function settle(frame: Frame, value: Value = empty): Frame {
  return { ...frame, value }
}

export function truth(value: Value): boolean | undefined {
  if (value.kind === 'alternatives') return common(value.items.map(truth))
  if (value.kind === 'primitive') return Boolean(value.value)
  if (value.kind === 'object' || value.kind === 'array' || value.kind === 'jsx' || value.kind === 'map' || value.kind === 'client' || value.kind === 'supabase' || value.kind === 'postgres' || value.kind === 'postgres-query' || value.kind === 'sql' || value.kind === 'typeorm' || value.kind === 'sequelize' || value.kind === 'qb' || value.kind === 'fn' || value.kind === 'class' || value.kind.startsWith('mongo-')) return true
}

export function promise(frame: Frame, value: Value, rejected = false, terminator?: string): Value {
  return { kind:'promise', value, rejected, terminator, writes:new Set(frame.writes) }
}

export function hasPendingEdge(frame: Frame) {
  return frame.edge !== undefined || [...frame.predecessors.values()].some(edge => edge.label !== undefined)
}

export function alternatives(value: Value): Value[] {
  return value.kind === 'alternatives' ? value.items : [value]
}

function common(values: (boolean | undefined)[]) {
  return values.every(value => value === values[0]) ? values[0] : undefined
}

export function nullish(value: Value): boolean | undefined {
  if (value.kind === 'alternatives') return common(value.items.map(nullish))
  if (value.kind === 'primitive') return value.value == null
  if (value.kind === 'cache') return true
  if (opaque(value) || value.kind === 'method' || (value.kind === 'data' && !value.family)) return undefined
  return false
}

export function capabilities(value: Value, frame: Frame, seen = new Set<Value>()): boolean {
  if (seen.has(value)) return false
  if (seen.size >= 200) return true
  seen.add(value)
  if (value.kind === 'alternatives') return value.items.some(item => capabilities(item,frame,seen))
  if (value.kind === 'promise') return capabilities(value.value,frame,seen)
  if (value.kind === 'drizzle' || value.kind === 'client' || value.kind === 'delegate' || value.kind === 'operation' || value.kind === 'supabase' || value.kind === 'postgres' || value.kind === 'postgres-query' || value.kind === 'sql' || value.kind === 'typeorm' || (value.kind === 'sequelize' && value.role !== 'instance') || (value.kind === 'qb' && value.role !== 'raw' && value.role !== 'group' && value.role !== 'noop') ||
    value.kind === 'firestore' || value.kind === 'firestore-ref' || value.kind === 'firestore-batch' || (value.kind.startsWith('mongo-') && value.kind !== 'mongo-doc')) return true
  if (value.kind === 'external') return !!value.risk || factoryExport(value.module, value.name) || !!postgresFactory(value.module, value.name)
  if (value.kind === 'method') return capabilities(value.receiver, frame, seen)
  if (value.kind === 'fn' && (value.closure?.size || value.receiver || value.bound?.length)) {
    if (value.bound?.some(item => capabilities(item,frame,seen))) return true
    return value.node.forEachDescendant(node => {
      if (Node.isThisExpression(node) && value.receiver && capabilities(value.receiver,frame,seen)) return true
      if (!Node.isIdentifier(node)) return
      for (const declaration of references(node)) {
        const captured = frame.env.get(declaration) ?? value.closure?.get(declaration)
        if (captured && capabilities(captured,frame,seen)) return true
      }
    }) === true
  }
  if (value.kind === 'jsx') return [...value.props.values(), ...value.children].some(item => capabilities(item, frame, seen))
  if (value.kind === 'map') return [...(frame.objects.get(value)?.values() ?? [])].some(item => capabilities(item,frame,seen))
  if (value.kind === 'object') return [...properties(value, frame).values()].some(item => capabilities(item, frame, seen))
  if (value.kind === 'array') return [...value.entries,...(frame.objects.get(value)?.values() ?? [])]
    .some(item => capabilities(item,frame,seen))
  return false
}

export function properties(value: Extract<Value,{ kind: 'object' }>, frame: Frame) {
  return frame.objects.get(value) ?? value.props
}

export function dataOnly(value: Value, frame: Frame, seen = new Set<Value>()): boolean {
  if (seen.has(value)) return true
  seen.add(value)
  switch (value.kind) {
    case 'data':
    case 'primitive': return true
    case 'typed': {
      const type = value.type ?? value.node.getType()
      const parts = type.isUnion() ? type.getUnionTypes() : [type]
      return parts.every(part => part.isString() || part.isStringLiteral() || part.isNumber() ||
        part.isNumberLiteral() || part.isBoolean() || part.isBooleanLiteral() || part.isNull() || part.isUndefined())
    }
    case 'alternatives': return value.items.every(item => dataOnly(item,frame,seen))
    case 'object': return !value.open && !value.setters?.size &&
      [...properties(value,frame).values()].every(item => dataOnly(item,frame,seen))
    case 'array': return !value.open && value.entries.every(item => dataOnly(item,frame,seen)) &&
      [...(frame.objects.get(value)?.values() ?? [])].every(item => dataOnly(item,frame,seen))
    default: return false
  }
}

export function typedShape(node: Node, original = node.getType()): Map<string, Value> | undefined {
  if (original.isAny() || original.isUnknown()) return
  const type = original.getNonNullableType()
  if (!type.isObject() || type.isArray() || type.getStringIndexType() || type.getNumberIndexType() || type.getCallSignatures().length) return
  return new Map(type.getProperties().map(property => {
    const member = property.getTypeAtLocation(node)
    return [property.getName(), member.isAny() || member.isUnknown() ? unknown : { kind:'typed', node, type:member }]
  }))
}

export function shape(value: Value, frame: Frame) {
  if (value.kind === 'object') return value.open ? undefined : properties(value, frame)
  if (value.kind === 'typed') return typedShape(value.node, value.type)
}

export function opaque(value: Value) {
  return value.kind === 'unknown' || value.kind === 'external' || value.kind === 'typed'
}
