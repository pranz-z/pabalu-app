import { Node } from 'ts-morph'
import type { Walker } from '../analysis/walker.js'
import { joinValues } from '../analysis/join.js'
import { transactionDisplay } from '../analysis/queries.js'
import { withDisplayFrame } from '../analysis/teaching.js'
import { alternatives, clone, data, empty, external, primitive, promise, properties, settle, unknown, type Frame, type Value } from '../analysis/values.js'
import { sharedReason } from './collections.js'
import { collectionOf, staticHandle, staticModel } from './handles.js'
import { firedHooks } from './hooks.js'
import type { Hook } from './schema.js'

type Mongo = Extract<Value, { kind: `mongo-${string}` }>

export const isMongo = (value: Value): value is Mongo => value.kind.startsWith('mongo-')

const text = (value: Value | undefined) => value?.kind === 'primitive' && typeof value.value === 'string' ? value.value : undefined

/** The model value for a Mongoose model name; a name with no model, or defined twice, can't be resolved. */
export function modelValue(walk: Walker, name: string | undefined, site: Node): Value {
  const context = walk.context.mongodb
  const known = name !== undefined && context?.mongoose.has(name) && !context.duplicates.has(name)
  return known ? { kind: 'mongo-model', model: context!.names.get(name!), site } : { kind: 'mongo-model', lookup: name, site }
}

/** A collection value by its collection name: the model shown for it, when the pre-pass listed it. */
export function collectionValue(walk: Walker, name: string | undefined, site: Node): Value {
  return { kind: 'mongo-collection', name, model: name === undefined ? undefined : walk.context.mongodb?.collections.get(name), site }
}

/** What a name stands for when the pre-pass can tell statically: a model, a client, a database or a collection. */
export function staticMongo(walk: Walker, site: Node): Value | undefined {
  const model = staticModel(site)
  if (model) return modelValue(walk, model, site)
  const handle = staticHandle(site)
  if (handle === 'client') return { kind: 'mongo-client' }
  if (handle === 'db') return { kind: 'mongo-db' }
  // A collection whose name the pre-pass can't fix (a helper's parameter) is left to the trace, which may know it.
  const name = handle === 'collection' ? collectionOf(site) : undefined
  if (name !== undefined) return collectionValue(walk, name, site)
}

/** A call to a function or constructor from `mongoose` or `mongodb`. */
export function mongoFunction(walk: Walker, target: Value, args: Value[], site: Node, frame: Frame, construct: boolean): Frame[] | undefined {
  if (target.kind === 'mongo-next') {
    walk.covered.add(site)
    return [settle(frame, empty)]
  }
  const external = target.kind === 'external' ? target : target.kind === 'method' && target.receiver.kind === 'external' ? { ...target.receiver, name: target.name, root: target.receiver.name } : undefined
  if (!external || (external.module !== 'mongoose' && external.module !== 'mongodb')) return
  const name = external.name
  if (external.module === 'mongodb' && name === 'MongoClient' && construct) {
    walk.covered.add(site)
    return [settle(frame, { kind: 'mongo-client' })]
  }
  if (external.module === 'mongodb' && name === 'connect' && 'root' in external && external.root === 'MongoClient') {
    walk.covered.add(site)
    return [settle(frame, promise(frame, { kind: 'mongo-client' }))]
  }
  if (external.module === 'mongoose' && 'root' in external && external.root === 'connection') {
    return mongoMethod(walk, { kind: 'mongo-db', connection: true }, name ?? '', args, site, frame)
  }
  if (external.module === 'mongoose' && name === 'startSession') {
    walk.covered.add(site)
    return [settle(frame, promise(frame, { kind: 'mongo-session' }))]
  }
  if (external.module === 'mongoose' && name === 'model') {
    walk.covered.add(site)
    return [settle(frame, modelValue(walk, text(args[0]), site))]
  }
}

/** A property read on a MongoDB value. Methods are judged when they are called; a document's other properties are its data. */
export function mongoMember(walk: Walker, receiver: Mongo, key: string | undefined, site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  if (receiver.kind === 'mongo-models') return [settle(frame, modelValue(walk, key, site))]
  if (receiver.kind === 'mongo-db' && receiver.connection && key === 'db') return [settle(frame, { kind: 'mongo-db' })]
  // A document's `constructor` and a query's `model` are the model (as `this` in middleware uses them).
  if ((receiver.kind === 'mongo-doc' && key === 'constructor') || (receiver.kind === 'mongo-query' && key === 'model' && receiver.mongoose)) {
    return [settle(frame, receiver.model ? { kind: 'mongo-model', model: receiver.model, site } : unknown)]
  }
  const parent = site.getParent()
  const called = Node.isCallExpression(parent) && parent.getExpression() === site
  if (receiver.kind === 'mongo-doc' && !called) return [settle(frame, data)]
  return [settle(frame, { kind: 'method', receiver, name: key ?? '[dynamic]' })]
}

/** A property read on the `mongoose` package: `mongoose.models` and `mongoose.connection`. */
export function mongooseMember(walk: Walker, key: string | undefined, site: Node, frame: Frame): Frame[] | undefined {
  if (key === 'models') {
    walk.covered.add(site)
    return [settle(frame, { kind: 'mongo-models' })]
  }
  if (key === 'connection') {
    walk.covered.add(site)
    return [settle(frame, { kind: 'mongo-db', connection: true })]
  }
}

type Query = Extract<Value, { kind: 'mongo-query' }>
type Cursor = Extract<Value, { kind: 'mongo-cursor' }>

/** Mongoose model reads: whether they read one document, and what they resolve to without `lean()`. */
const modelReads = new Map<string, { one: boolean; docs?: 'one' | 'many' }>([
  ['find', { one: false, docs: 'many' }], ['where', { one: false, docs: 'many' }], ['findOne', { one: true, docs: 'one' }], ['findById', { one: true, docs: 'one' }],
  ['countDocuments', { one: false }], ['estimatedDocumentCount', { one: false }], ['exists', { one: true }], ['distinct', { one: false }], ['aggregate', { one: false }],
])
const updates = new Set(['updateOne', 'updateMany', 'findOneAndUpdate', 'findByIdAndUpdate', 'replaceOne', 'findOneAndReplace'])
/** Deletes that return the document they remove, so they read it too. */
const removes = new Set(['findOneAndDelete', 'findByIdAndDelete', 'findOneAndRemove', 'findByIdAndRemove'])
const deletes = new Set(['deleteOne', 'deleteMany', 'findOneAndDelete', 'findByIdAndDelete', 'findOneAndRemove', 'findByIdAndRemove'])
const driverReads = new Map([['findOne', true], ['countDocuments', false], ['estimatedDocumentCount', false], ['distinct', false]])
const bulkOps = new Map([['insertOne', 'create'], ['updateOne', 'update'], ['updateMany', 'update'], ['replaceOne', 'update'], ['deleteOne', 'delete'], ['deleteMany', 'delete']])
/** Query and aggregate builder methods that keep the query and add no effect. */
const queryChain = new Set(['select', 'sort', 'limit', 'skip', 'where', 'equals', 'session', 'gt', 'gte', 'lt', 'lte', 'in', 'nin', 'ne', 'or', 'nor', 'and',
  'exists', 'regex', 'slice', 'elemMatch', 'size', 'all', 'mod', 'near', 'maxTimeMS', 'hint', 'collation', 'comment', 'read', 'setOptions', 'projection',
  'batchSize', 'allowDiskUse', 'orFail', 'transform', 'populate', 'lean', 'match', 'group', 'project', 'unwind', 'addFields', 'facet', 'count', 'sample',
  'option', 'append', 'lookup', 'sortByCount', 'replaceRoot', 'search', 'set', 'select'])
const cursorChain = new Set(['sort', 'limit', 'skip', 'project', 'filter', 'batchSize', 'hint', 'collation', 'comment', 'maxTimeMS', 'min', 'max',
  'allowDiskUse', 'addCursorFlag', 'map', 'match', 'group', 'unwind', 'addFields', 'lookup', 'withReadPreference', 'rewind', 'clone'])
const consumers = new Set(['toArray', 'next', 'tryNext', 'hasNext', 'forEach'])
const admin = new Set(['createIndex', 'createIndexes', 'dropIndex', 'dropIndexes', 'drop', 'rename', 'listIndexes', 'indexes', 'indexExists', 'indexInformation',
  'syncIndexes', 'ensureIndexes', 'diffIndexes', 'cleanIndexes', 'init', 'createCollection', 'createSearchIndex', 'createSearchIndexes', 'dropSearchIndex',
  'updateSearchIndex', 'listSearchIndexes', 'options', 'isCapped'])
const changeStreams = "Pabalu doesn't follow MongoDB change streams"
const adminCalls = "Pabalu doesn't follow MongoDB collection admin calls"
const outputs = "Pabalu doesn't follow MongoDB $out and $merge"

const isTrue = (value: Value | undefined) => !!value && alternatives(value).some(item => item.kind === 'primitive' && item.value === true)
const field = (value: Value | undefined, key: string, frame: Frame) =>
  value?.kind === 'object' ? properties(value, frame).get(key) : undefined

/** `{ upsert: true }` in a write's options. */
const upserts = (options: Value | undefined, frame: Frame) => !!options && alternatives(options).some(item => isTrue(field(item, 'upsert', frame)))

/** A read or write node, marked as a MongoDB one. */
function effect(walk: Walker, site: Node, model: string, op: string, frame: Frame) {
  walk.usedMongo = true
  walk.covered.add(site)
  walk.queryCalls.add(site)
  const id = ['findUnique', 'findMany'].includes(op) ? walk.flow.read(site, model, op, frame) : walk.flow.write(site, model, op, frame)
  walk.flow.nodes[Number(id)].store = 'mongodb'
}

/** The model a collection name is stored as, or the reason it has none. */
function stored(walk: Walker, name: string | undefined): { model?: string; problem?: string } {
  if (name === undefined) return { problem: 'Cannot resolve the MongoDB collection' }
  const owners = walk.context.mongodb?.shared.get(name)
  if (owners) return { problem: sharedReason(name, owners) }
  const model = walk.context.mongodb?.collections.get(name)
  return model ? { model } : { problem: `Pabalu found the collection ${name} only while tracing` }
}

/** The models an aggregation pipeline joins, and the stages Pabalu doesn't follow. */
function pipeline(walk: Walker, stages: Value | undefined, frame: Frame): { lookups: string[]; problems: string[] } {
  const lookups: string[] = [], problems: string[] = []
  const join = (name: string | undefined) => {
    const found = stored(walk, name)
    if (found.model) lookups.push(found.model)
    else problems.push(found.problem!)
  }
  // Literal stages, and stages added later (`steps.push({ $lookup })`), which the walk keeps beside the array.
  const list = stages ? alternatives(stages).flatMap(item => item.kind === 'array' ? [...item.entries, ...(frame.objects.get(item)?.values() ?? [])] : []) : []
  for (const stage of list.flatMap(alternatives)) {
    if (stage.kind !== 'object') continue
    for (const [key, value] of properties(stage, frame)) {
      if (key === '$lookup' || key === '$graphLookup') join(text(field(value, 'from', frame)))
      else if (key === '$unionWith') join(text(value) ?? text(field(value, 'coll', frame)))
      else if (key === '$out' || key === '$merge') problems.push(outputs)
    }
  }
  return { lookups, problems }
}

/** The Mongoose model behind a model name shown. */
function mongooseModel(walk: Walker, shown: string | undefined) {
  const context = walk.context.mongodb
  if (!context || shown === undefined) return
  for (const [name, value] of context.names) if (value === shown) return context.mongoose.get(name)
}

/** The models `populate(...)` reads: each path's `ref`. A path with no ref Pabalu can follow is a problem. */
function populated(walk: Walker, shown: string | undefined, spec: Value | undefined, frame: Frame): { models: string[]; problems: string[] } {
  const models: string[] = [], problems: string[] = []
  const model = mongooseModel(walk, shown)
  const paths = (value: Value | undefined): (string | undefined)[] => !value ? [undefined] : alternatives(value).flatMap(item => {
    if (item.kind === 'array' && !item.open) return item.entries.flatMap(paths)
    if (item.kind === 'object') return paths(field(item, 'path', frame))
    const found = text(item)
    return found === undefined ? [undefined] : found.split(/\s+/).filter(Boolean)
  })
  for (const path of paths(spec)) {
    const ref = path === undefined ? undefined : model?.refs.find(([name]) => name === path)?.[1]
    const target = ref === undefined ? undefined : walk.context.mongodb?.names.get(ref)
    if (target) models.push(target)
    else problems.push('Cannot resolve the populated model')
  }
  return { models, problems }
}

/** A Mongoose document, or null when a single-document query finds none. */
const maybeDoc = (model: string, frame: Frame): Value => joinValues([{ kind: 'mongo-doc', model, origin: 'read' }, primitive(null)], undefined, frame)

/**
 * Runs `run` between the model's middleware for this call: `pre` hooks before it, `post` hooks after, in registration order,
 * each walked with `this` bound to `self`. A hook path that throws ends before the operation.
 */
function guarded(walk: Walker, shown: string, call: string, receiver: 'model' | 'doc' | 'query', self: Value, site: Node, frame: Frame,
  run: (path: Frame) => Frame[], writes: boolean): Frame[] {
  const model = mongooseModel(walk, shown)
  if (model?.openHooks && writes) walk.reportData(site, 'mongo.call', `Mongoose middleware on ${shown} may run more effects`, frame)
  const { pre, post } = model ? firedHooks(model, call, receiver) : { pre: [], post: [] }
  const hooks = (list: Hook[], paths: Frame[]) => list.reduce((current, hook) => current.flatMap(path => {
    if (path.kind !== 'next') return [path]
    const value = path.value
    return walk.eval(hook.fn, path).flatMap(fn => {
      if (fn.kind !== 'next') return [fn]
      walk.middleware++
      try {
        return walk.invoke(fn.value, [{ kind: 'mongo-next' }], site, fn, true, self).map(done => done.kind === 'next' ? settle(done, value) : done)
      } finally {
        walk.middleware--
      }
    })
  }), paths)
  return hooks(post, hooks(pre, [frame]).flatMap(path => path.kind === 'next' ? run(path) : [path]))
}

/** Runs a query: records its reads and problems, and gives what it resolves to, with a failed path where failures are caught. */
export function executeMongo(walk: Walker, query: Query | Cursor, frame: Frame, site: Node = query.site): Frame[] {
  if (query.kind === 'mongo-query' && query.mongoose && (query.read || query.write) && query.op && query.model) {
    const [receiver, self] = query.doc ? ['doc', query.doc] as const : ['query', query] as const
    return guarded(walk, query.model, query.op, receiver, self, site, frame, path => runQuery(walk, query, path, site), !!query.write)
  }
  return runQuery(walk, query, frame, site)
}

function runQuery(walk: Walker, query: Query | Cursor, frame: Frame, site: Node): Frame[] {
  // A query or cursor runs once on a path: awaiting or exec-ing it again reads nothing more (Mongoose refuses to run a query twice).
  if (frame.ran?.has(query)) return [settle(frame, resultOf(query, frame))]
  frame = { ...frame, ran: new Set([...frame.ran ?? [], query]) }
  // A query with no model yet still uses MongoDB: a schema change may give it one.
  walk.usedMongo = true
  const failure = frame.capture && clone(frame, { kind: 'throw', value: external, edge: 'query failed' })
  walk.covered.add(site)
  const read = query.kind === 'mongo-cursor' || query.read
  if (read && query.model) effect(walk, site, query.model, query.one ? 'findUnique' : 'findMany', frame)
  if (query.kind === 'mongo-query' && query.write && query.model) effect(walk, site, query.model, query.write, frame)
  const extra = query.kind === 'mongo-query' ? [...query.populate, ...query.lookups] : query.lookups
  for (const model of new Set(extra)) effect(walk, site, model, 'findMany', frame)
  for (const reason of new Set(query.problems)) walk.reportData(site, 'mongo.call', reason, frame)
  const result = resultOf(query, frame)
  return failure ? [settle(frame, result), failure] : [settle(frame, result)]
}

/** What a query resolves to: Mongoose documents unless `lean()`, otherwise plain data. */
function resultOf(query: Query | Cursor, frame: Frame): Value {
  const docs = query.kind === 'mongo-query' && query.model ? query.docs : undefined
  return docs === 'one' ? maybeDoc(query.model!, frame) : docs === 'many' ? { kind: 'array', entries: [{ kind: 'mongo-doc', model: query.model!, origin: 'read' }], open: true } as Value : data
}

/** A write that runs at the call: a promise of `result` and, where failures are caught, a rejected one. */
function write(walk: Walker, effects: [model: string, op: string][], site: Node, frame: Frame, result: Value = data): Frame[] {
  const failure = frame.capture ? clone(frame) : undefined
  walk.covered.add(site)
  for (const [model, op] of effects) effect(walk, site, model, op, frame)
  const paths: Frame[] = [settle(frame, promise(frame, result))]
  if (failure) paths.push({ ...failure, predecessors: frame.predecessors, value: promise(failure, external, true) })
  return paths
}

/** The writes a `bulkWrite([...])` makes, one per operation key. */
function bulk(walk: Walker, model: string, operations: Value | undefined, site: Node, frame: Frame): [string, string][] {
  const list = operations && alternatives(operations).length === 1 && operations.kind === 'array' && !operations.open ? operations.entries : undefined
  if (!list) {
    walk.reportData(site, 'mongo.target', 'Cannot resolve the MongoDB bulk operations', frame)
    return []
  }
  const effects: [string, string][] = []
  for (const entry of list.flatMap(alternatives)) {
    if (entry.kind !== 'object') {
      walk.reportData(site, 'mongo.target', 'Cannot resolve the MongoDB bulk operations', frame)
      continue
    }
    for (const [key, value] of properties(entry, frame)) {
      const op = bulkOps.get(key)
      if (!op) walk.reportData(site, 'mongo.call', 'Unknown MongoDB bulk operation ' + key, frame)
      else effects.push([model, op === 'update' && isTrue(field(value, 'upsert', frame)) ? 'upsert' : op])
    }
  }
  return effects
}

/** A method on a resolved Mongoose model. */
function modelMethod(walk: Walker, model: string, name: string, args: Value[], site: Node, frame: Frame): Frame[] {
  const reading = modelReads.get(name)
  if (reading) {
    const joined = name === 'aggregate' ? pipeline(walk, args[0], frame) : { lookups: [], problems: [] }
    return [settle(frame, { kind: 'mongo-query', model, op: name, mongoose: true, read: true, ...reading, populate: [], ...joined, site })]
  }
  const self: Value = { kind: 'mongo-model', model, site }
  const guard = (receiver: Value, run: (path: Frame) => Frame[]) => guarded(walk, model, name, 'model', receiver, site, frame, run, true)
  if (name === 'create') return guard({ kind: 'mongo-doc', model, origin: 'new' }, path => write(walk, [[model, 'create']], site, path, { kind: 'mongo-doc', model, origin: 'read' }))
  if (name === 'insertMany') return guard(self, path => write(walk, [[model, 'create']], site, path))
  // Like reads, Mongoose update and delete queries run only where they are awaited, exec-ed or returned; their middleware runs there too.
  const pending = updates.has(name) ? (upserts(args[2], frame) ? 'upsert' : 'update') : deletes.has(name) ? 'delete' : undefined
  if (pending) return [settle(frame, { kind: 'mongo-query', model, op: name, mongoose: true, one: removes.has(name), read: removes.has(name), write: pending, populate: [], lookups: [], problems: [], site })]
  if (name === 'bulkWrite') return guard(self, path => write(walk, bulk(walk, model, args[0], site, path), site, path))
  if (name === 'hydrate') return [settle(frame, { kind: 'mongo-doc', model, origin: 'unknown' })]
  if (name === 'populate') {
    const found = populated(walk, model, args[1], frame)
    for (const target of new Set(found.models)) effect(walk, site, target, 'findMany', frame)
    for (const reason of new Set(found.problems)) walk.reportData(site, 'mongo.call', reason, frame)
    return [settle(frame, promise(frame, args[0] ?? data))]
  }
  if (name === 'watch') walk.reportData(site, 'mongo.call', changeStreams, frame)
  else if (admin.has(name)) walk.reportData(site, 'mongo.call', adminCalls, frame)
  else walk.reportData(site, 'mongo.call', 'Unknown MongoDB method ' + name, frame)
  return [settle(frame, unknown)]
}

/** A method on a driver collection. */
function collectionMethod(walk: Walker, collection: Extract<Value, { kind: 'mongo-collection' }>, name: string, args: Value[], site: Node, frame: Frame): Frame[] {
  const target = collection.model ? { model: collection.model } : stored(walk, collection.name)
  if (name === 'find' || name === 'aggregate') {
    const joined = name === 'aggregate' ? pipeline(walk, args[0], frame) : { lookups: [], problems: [] }
    return [settle(frame, { kind: 'mongo-cursor', model: target.model, one: false, lookups: joined.lookups,
      problems: [...(target.problem ? [target.problem] : []), ...joined.problems], site })]
  }
  if (name === 'watch') {
    walk.reportData(site, 'mongo.call', changeStreams, frame)
    return [settle(frame, unknown)]
  }
  if (admin.has(name)) {
    walk.reportData(site, 'mongo.call', adminCalls, frame)
    return [settle(frame, promise(frame, data))]
  }
  const one = driverReads.get(name)
  const op = one !== undefined ? undefined : name === 'insertOne' || name === 'insertMany' ? 'create'
    : updates.has(name) ? (upserts(args[2], frame) ? 'upsert' : 'update') : deletes.has(name) ? 'delete' : undefined
  if (one === undefined && !op && name !== 'bulkWrite') {
    walk.reportData(site, 'mongo.call', 'Unknown MongoDB method ' + name, frame)
    return [settle(frame, unknown)]
  }
  if (!target.model) {
    walk.reportData(site, 'mongo.target', target.problem!, frame)
    return [settle(frame, promise(frame, data))]
  }
  if (one !== undefined) {
    const failure = frame.capture && clone(frame, { kind: 'throw', value: external, edge: 'query failed' })
    effect(walk, site, target.model, one ? 'findUnique' : 'findMany', frame)
    return failure ? [settle(frame, promise(frame, data)), failure] : [settle(frame, promise(frame, data))]
  }
  // `findOneAndDelete` returns the document it removes: a read, then the delete.
  if (removes.has(name)) effect(walk, site, target.model, 'findUnique', frame)
  return write(walk, name === 'bulkWrite' ? bulk(walk, target.model, args[0], site, frame) : [[target.model, op!]], site, frame)
}

/** A method on a Mongoose query: a builder keeps it; `exec`, `then`, `catch` and `finally` run it. */
function queryMethod(walk: Walker, query: Query, name: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  if (['exec', 'then', 'catch', 'finally'].includes(name)) {
    return executeMongo(walk, query, frame, site).flatMap(path => {
      const result = promise(path, path.value, path.kind === 'throw'), next = settle({ ...path, kind: 'next' }, result)
      return name === 'exec' ? [next] : walk.invoke({ kind: 'method', receiver: result, name }, args, site, next, observe)
    })
  }
  if (name === 'cursor') return [settle(frame, { kind: 'mongo-cursor', model: query.read ? query.model : undefined, one: false,
    lookups: [...query.populate, ...query.lookups], problems: query.problems, site })]
  if (!queryChain.has(name)) {
    walk.reportData(site, 'mongo.call', 'Unknown MongoDB method ' + name, frame)
    return [settle(frame, unknown)]
  }
  let next: Query = { ...query, site }
  if (name === 'lean') next = { ...next, docs: undefined }
  if (name === 'populate') {
    const found = populated(walk, query.model, args[0], frame)
    next = { ...next, populate: [...next.populate, ...found.models], problems: [...next.problems, ...found.problems] }
  }
  if (name === 'lookup' || name === 'append') {
    const stages: Value = name === 'lookup' ? { kind: 'array', entries: [{ kind: 'object', props: new Map([['$lookup', args[0] ?? unknown]]) }] } : { kind: 'array', entries: args }
    const joined = pipeline(walk, stages, frame)
    next = { ...next, lookups: [...next.lookups, ...joined.lookups], problems: [...next.problems, ...joined.problems] }
  }
  return [settle(frame, next)]
}

/** A method on a driver cursor: a builder keeps it; `toArray`, `next`, `forEach` and the like read. */
function cursorMethod(walk: Walker, cursor: Cursor, name: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  if (consumers.has(name)) {
    return executeMongo(walk, cursor, frame, site).flatMap(path => {
      if (path.kind !== 'next') return [path]
      if (name === 'forEach' && args[0]) return walk.invoke(args[0], [data], site, path, observe).map(done => done.kind === 'next' ? settle(done, promise(done, data)) : done)
      return [settle(path, promise(path, data))]
    })
  }
  if (name === 'close') return [settle(frame, promise(frame, data))]
  if (!cursorChain.has(name)) {
    walk.reportData(site, 'mongo.call', 'Unknown MongoDB method ' + name, frame)
    return [settle(frame, unknown)]
  }
  return [settle(frame, { ...cursor, site })]
}

/** A method on a Mongoose document: `save` creates, updates or upserts by where the document came from. */
function documentMethod(walk: Walker, doc: Extract<Value, { kind: 'mongo-doc' }>, name: string, args: Value[], site: Node, frame: Frame): Frame[] {
  const guard = (run: (path: Frame) => Frame[]) => guarded(walk, doc.model, name, 'doc', doc, site, frame, run, true)
  if (name === 'save') return guard(path => write(walk, [[doc.model, doc.origin === 'new' ? 'create' : doc.origin === 'read' ? 'update' : 'upsert']], site, path, { ...doc, origin: 'read' }))
  // A document's deleteOne and updateOne return a query: they run, with the document's middleware, where it runs.
  const pending = name === 'deleteOne' ? 'delete' : name === 'updateOne' ? (upserts(args[1], frame) ? 'upsert' : 'update') : undefined
  if (pending) return [settle(frame, { kind: 'mongo-query', model: doc.model, op: name, mongoose: true, one: false, read: false, write: pending, doc, populate: [], lookups: [], problems: [], site })]
  if (name === 'model') return [settle(frame, modelValue(walk, text(args[0]), site))]
  walk.covered.add(site)
  // Other document methods (`isModified`, `toObject`, `get`, ...) only read the document.
  if (name !== 'populate') return [settle(frame, data)]
  const found = populated(walk, doc.model, args[0], frame)
  for (const target of new Set(found.models)) effect(walk, site, target, 'findMany', frame)
  for (const reason of new Set(found.problems)) walk.reportData(site, 'mongo.call', reason, frame)
  walk.covered.add(site)
  return [settle(frame, promise(frame, doc))]
}

/** A method called on a MongoDB value. */
export function mongoMethod(walk: Walker, receiver: Mongo, name: string, args: Value[], site: Node, frame: Frame, observe = false): Frame[] {
  walk.covered.add(site)
  if (receiver.kind === 'mongo-session') {
    if (name === 'withTransaction') return transaction(walk, args[0], [receiver], site, frame, observe)
    if (['startTransaction', 'commitTransaction', 'abortTransaction', 'endSession'].includes(name)) return [settle(frame, promise(frame, data))]
  }
  if (receiver.kind === 'mongo-client') {
    if (name === 'startSession') return [settle(frame, { kind: 'mongo-session' })]
    if (name === 'withSession') {
      const callback = args.at(-1)
      if (callback && alternatives(callback).every(item => item.kind === 'fn')) return walk.invoke(callback, [{ kind: 'mongo-session' }], site, frame, observe)
    }
    if (name === 'db') return [settle(frame, { kind: 'mongo-db' })]
    if (name === 'connect') return [settle(frame, promise(frame, receiver))]
    if (name === 'close') return [settle(frame, promise(frame, data))]
  }
  if (receiver.kind === 'mongo-db') {
    if (name === 'collection') return [settle(frame, collectionValue(walk, text(args[0]), site))]
    if (receiver.connection && name === 'model') return [settle(frame, modelValue(walk, text(args[0]), site))]
    if (receiver.connection && name === 'getClient') return [settle(frame, { kind: 'mongo-client' })]
    if (receiver.connection && name === 'startSession') return [settle(frame, promise(frame, { kind: 'mongo-session' }))]
    if (receiver.connection && name === 'transaction') return transaction(walk, args[0], [{ kind: 'mongo-session' }], site, frame, observe)
  }
  if (receiver.kind === 'mongo-model' && receiver.model === undefined) {
    walk.reportData(site, 'mongo.target', 'Cannot resolve the Mongoose model' + (receiver.lookup ? ' ' + receiver.lookup : ''), frame)
    return [settle(frame, unknown)]
  }
  if (receiver.kind === 'mongo-model') return modelMethod(walk, receiver.model!, name, args, site, frame)
  if (receiver.kind === 'mongo-collection') return collectionMethod(walk, receiver, name, args, site, frame)
  if (receiver.kind === 'mongo-query') return queryMethod(walk, receiver, name, args, site, frame, observe)
  if (receiver.kind === 'mongo-cursor') return cursorMethod(walk, receiver, name, args, site, frame, observe)
  if (receiver.kind === 'mongo-doc') return documentMethod(walk, receiver, name, args, site, frame)
  walk.reportData(site, 'mongo.call', 'Unknown MongoDB method ' + name, frame)
  return [settle(frame, unknown)]
}

/** `new Model(data)` makes a document not yet saved. */
export function mongoConstruct(walk: Walker, target: Value, site: Node, frame: Frame): Frame[] | undefined {
  if (target.kind !== 'mongo-model') return
  walk.covered.add(site)
  if (target.model === undefined) {
    walk.reportData(site, 'mongo.target', 'Cannot resolve the Mongoose model' + (target.lookup ? ' ' + target.lookup : ''), frame)
    return [settle(frame, unknown)]
  }
  return [settle(frame, { kind: 'mongo-doc', model: target.model, origin: 'new' })]
}

/** Walks a transaction callback inside a transaction step. */
function transaction(walk: Walker, callback: Value | undefined, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  walk.covered.add(site)
  const display = transactionDisplay(walk, site, 'withTransaction', frame)
  if (!callback || !alternatives(callback).every(item => item.kind === 'fn')) {
    walk.reportData(site, 'mongo.target', 'Cannot resolve the MongoDB transaction callback', frame)
    return [settle(frame, unknown)]
  }
  return withDisplayFrame(frame, display, displayFrames =>
    walk.invoke(callback, args, site, { ...frame, displayFrames }, observe).map(path => ({ ...path, displayFrames: frame.displayFrames })))
}
