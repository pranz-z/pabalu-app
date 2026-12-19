import type { Node } from 'ts-morph'
import type { Walker } from '../analysis/walker.js'
import { transactionDisplay } from '../analysis/queries.js'
import { withDisplayFrame } from '../analysis/teaching.js'
import { alternatives, clone, data, external, promise, properties, settle, unknown, type Frame, type Value } from '../analysis/values.js'
import { firestoreDataFree, firestoreFactory } from './client.js'
import { queryMethods, refMethods, staticRef, webModules } from './collections.js'

type Ref = Extract<Value, { kind: 'firestore-ref' }>
type Store = Extract<Value, { kind: 'firestore' | 'firestore-ref' | 'firestore-batch' }>

export const isStore = (value: Value): value is Store =>
  value.kind === 'firestore' || value.kind === 'firestore-ref' || value.kind === 'firestore-batch'

const text = (value: Value | undefined) => value?.kind === 'primitive' && typeof value.value === 'string' ? value.value : undefined

/** A reference from a base (the handle or another reference) and path parts, as `collection`, `doc` and `collectionGroup` build it. */
function reference(method: string, base: Value | undefined, parts: Value[], site: Node): Ref {
  const unresolved = (): Ref => {
    // The pre-pass may still know the path from the code's text, e.g. through a `const` reference.
    const found = staticRef(site)
    return found ? { kind: 'firestore-ref', doc: found.doc, site, ...(found.group ? { group: found.group } : { path: found.segments }) }
      : { kind: 'firestore-ref', doc: method === 'doc', site }
  }
  if (method === 'collectionGroup') {
    const group = text(parts[0])
    return base?.kind === 'firestore' && group && !group.includes('/') ? { kind: 'firestore-ref', doc: false, group, site } : unresolved()
  }
  const from = base?.kind === 'firestore' ? { path: [] as string[], doc: true }
    : base?.kind === 'firestore-ref' && base.path && !base.group ? { path: base.path, doc: base.doc } : undefined
  if (!from) return unresolved()
  const path = [...from.path]
  if (method === 'doc' && !parts.length && !from.doc) path.push('{id}')
  for (const part of parts) {
    const value = text(part)
    for (const piece of value === undefined ? [undefined] : value.split('/').filter(Boolean)) {
      if (path.length % 2 === 1) path.push('{id}')
      else if (piece === undefined) return unresolved()
      else path.push(piece)
    }
  }
  const doc = path.length % 2 === 0
  if (!path.length || (method === 'collection' && doc) || (method === 'doc' && !doc)) return unresolved()
  return { kind: 'firestore-ref', path, doc, site }
}

const webReads = new Set(['getDoc', 'getDocs', 'getDocFromServer', 'getDocsFromServer', 'getDocFromCache', 'getDocsFromCache',
  'getCountFromServer', 'getAggregateFromServer', 'getCount', 'getAggregate'])
const webWrites = new Map([['addDoc', 'create'], ['setDoc', 'upsert'], ['updateDoc', 'update'], ['deleteDoc', 'delete']])
const adminWrites = new Map([['add', 'create'], ['set', 'upsert'], ['create', 'upsert'], ['update', 'update'], ['delete', 'delete']])
const unfollowed = new Map([
  ['bulkWriter', "Pabalu doesn't follow Firestore bulk writers"],
  ['listCollections', "Pabalu doesn't follow Firestore collection listings"],
  ['listDocuments', "Pabalu doesn't follow Firestore document listings"],
])

/** `set` and `setDoc` with `{ merge: true }` or `mergeFields` change a document instead of replacing it. */
function merges(options: Value | undefined, frame: Frame) {
  return !!options && alternatives(options).some(item => {
    if (item.kind !== 'object') return false
    const fields = properties(item, frame)
    const merge = fields.get('merge')
    return fields.has('mergeFields') || (merge?.kind === 'primitive' && merge.value === true)
  })
}

/** The models a reference stands for: one collection, or every known collection a collection group names. */
function targets(walk: Walker, ref: Value, site: Node, frame: Frame): string[] {
  if (ref.kind !== 'firestore-ref' || (!ref.path && !ref.group)) {
    walk.reportData(site, 'firestore.target', 'Cannot resolve the Firestore collection', frame)
    return []
  }
  const paths = walk.context.firestore?.paths ?? new Map<string, string>()
  if (ref.group) {
    const found = [...paths].filter(([path]) => path.split('/').at(-1) === ref.group).map(([, model]) => model)
    if (!found.length) walk.reportData(site, 'firestore.target', 'Cannot resolve the Firestore collection', frame)
    return found
  }
  const path = ref.path!.slice(0, ref.doc ? -1 : undefined).join('/')
  const model = paths.get(path)
  if (!model) walk.reportData(site, 'firestore.target', `Pabalu found the collection ${path} only while tracing`, frame)
  return model ? [model] : []
}

type Effect = [ref: Value, op: string, optional?: boolean]

/** What a queued batch write holds on a path that never queued it. */
const absent = (value: Value) => value.kind === 'unbound' || (value.kind === 'primitive' && value.value === undefined)

/** A stable name for a reference's target, for the batch queue's keys. */
const describe = (value: Value) => value.kind === 'firestore-ref' ? (value.group ? '*' + value.group : (value.path ?? []).join('/') || '?') : absent(value) ? '' : '?'
const each = (refs: Value[], op: string) => refs.map((ref): Effect => [ref, op])

/** Records reads (`op` "read") and writes on references. */
function record(walk: Walker, effects: Effect[], site: Node, frame: Frame) {
  walk.usedFirestore = true
  walk.covered.add(site)
  walk.queryCalls.add(site)
  const before = new Set(frame.writes)
  const sure = new Set<string>()
  const maybe = new Set<string>()
  for (const [item, op, optional] of effects) for (const ref of alternatives(item)) {
    for (const model of targets(walk, ref, site, frame)) {
      const id = op === 'read' ? walk.flow.read(site, model, ref.kind === 'firestore-ref' && ref.doc ? 'findUnique' : 'findMany', frame)
        : walk.flow.write(site, model, op, frame)
      walk.flow.nodes[Number(id)].store = 'firestore'
      if (op !== 'read') (optional ? maybe : sure).add(model + '.' + op)
    }
  }
  // A write only some paths queued is not one this path is sure to make.
  for (const key of maybe) if (!sure.has(key) && !before.has(key)) frame.writes.delete(key)
}

/** Runs reads and writes. A running call gives a promise of data and, where failures are caught, a rejected one. A listener gives data. */
function run(walk: Walker, effects: Effect[], site: Node, frame: Frame, listen = false): Frame[] {
  const failure = frame.capture && !listen ? clone(frame) : undefined
  record(walk, effects, site, frame)
  if (listen) return [settle(frame, data)]
  const result: Frame[] = [{ ...frame, value: promise(frame, data) }]
  if (failure) result.push({ ...failure, predecessors: frame.predecessors, value: promise(failure, external, true) })
  return result
}

/** Walks a transaction callback with the transaction value, inside a transaction step. */
function transaction(walk: Walker, callback: Value | undefined, site: Node, frame: Frame, observe: boolean): Frame[] {
  walk.covered.add(site)
  const display = transactionDisplay(walk, site, 'runTransaction', frame)
  if (callback?.kind !== 'fn') {
    walk.reportData(site, 'firestore.target', 'Cannot resolve the Firestore transaction callback', frame)
    return [settle(frame, unknown)]
  }
  return withDisplayFrame(frame, display, displayFrames =>
    walk.invoke(callback, [{ kind: 'firestore', transaction: true }], site, { ...frame, displayFrames }, observe)
      .map(path => ({ ...path, displayFrames: frame.displayFrames })))
}

function newBatch(walk: Walker, site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  const batch: Value = { kind: 'firestore-batch', site }
  frame.objects.set(batch, new Map())
  return [settle(frame, batch)]
}

/** `set`, `update`, `delete` and `create` on a batch queue a write; `commit()` runs them all at once. */
function batchCall(walk: Walker, batch: Extract<Value, { kind: 'firestore-batch' }>, name: string, args: Value[], site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  const queued = frame.objects.get(batch) ?? new Map<string, Value>()
  const write = adminWrites.get(name)
  if (write && name !== 'add') {
    const op = name === 'set' && merges(args[2], frame) ? 'update' : write
    const given = args[0] ?? unknown
    const target = alternatives(given).map(describe).sort().join('|')
    const key = `${site.getStart()}:${target}:${op}`
    // One entry per queuing call and target, so a loop or a repeated helper call settles instead of growing
    // the queue; a loop's next pass keeps the reference it queued before, which names the same target.
    const before = queued.has(key) ? alternatives(queued.get(key)!).filter(item => !absent(item)) : []
    const ref = before.length === 1 && describe(before[0]) === target ? before[0] : given
    frame.objects.set(batch, new Map(queued).set(key, ref))
    return [settle(frame, batch)]
  }
  if (name === 'commit') {
    frame.objects.set(batch, new Map())
    // Each queued write happens here, in the order it was queued. A write queued on only some paths
    // reaches here joined with nothing: it is a "may" write, and the nothing is not an unknown.
    return run(walk, [...queued].flatMap(([key, value]): Effect[] => {
      const refs = alternatives(value).filter(item => !absent(item))
      const op = key.slice(key.lastIndexOf(':') + 1)
      return refs.map(ref => [ref, op, refs.length < alternatives(value).length])
    }), site, frame)
  }
  walk.reportData(site, 'firestore.call', 'Unknown Firestore method ' + name, frame)
  return [settle(frame, unknown)]
}

/** A call to a Firestore function or constructor: the handle, a reference, or a value that only builds data. */
export function firestoreFunction(walk: Walker, target: Value, args: Value[], site: Node, frame: Frame, construct: boolean, observe: boolean): Frame[] | undefined {
  if (target.kind !== 'external' || !target.module) return
  if (firestoreFactory(target.module, target.name, construct)) {
    walk.covered.add(site)
    return [settle(frame, { kind: 'firestore' })]
  }
  if (!webModules.has(target.module) || !target.name) return
  if (webReads.has(target.name)) return run(walk, each(args.slice(0, 1), 'read'), site, frame)
  if (target.name === 'runTransaction') return transaction(walk, args[1], site, frame, observe)
  if (target.name === 'writeBatch') return newBatch(walk, site, frame)
  if (target.name === 'onSnapshot') return run(walk, each(args.slice(0, 1), 'read'), site, frame, true)
  const write = webWrites.get(target.name)
  if (write) return run(walk, each(args.slice(0, 1), write === 'upsert' && merges(args[2], frame) ? 'update' : write), site, frame)
  if (refMethods.has(target.name)) {
    walk.covered.add(site)
    return [settle(frame, reference(target.name, args[0], args.slice(1), site))]
  }
  if (target.name === 'query') {
    walk.covered.add(site)
    return [settle(frame, args[0]?.kind === 'firestore-ref' ? args[0] : reference('query', undefined, [], site))]
  }
  if (firestoreDataFree(target.module, target.name)) {
    walk.covered.add(site)
    return [settle(frame, data)]
  }
}

/** A property read on a Firestore value. Methods are judged when they are called. */
export function firestoreMember(walk: Walker, receiver: Store, key: string | undefined, site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  if (receiver.kind === 'firestore-ref') {
    if (key === 'id' || key === 'path') return [settle(frame, data)]
    if (key === 'firestore') return [settle(frame, { kind: 'firestore' })]
    if (key === 'parent') {
      const path = receiver.path?.slice(0, -1)
      return [settle(frame, path?.length ? { kind: 'firestore-ref', path, doc: path.length % 2 === 0, site } : { kind: 'firestore-ref', doc: !receiver.doc, site })]
    }
  }
  return [settle(frame, { kind: 'method', receiver, name: key ?? '[dynamic]' })]
}

/** A method called on the handle or a reference, in the Admin SDK's chain style. */
export function firestoreMethod(walk: Walker, receiver: Store, name: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  walk.covered.add(site)
  if (receiver.kind === 'firestore-batch') return batchCall(walk, receiver, name, args, site, frame)
  if (receiver.kind === 'firestore' && receiver.transaction) {
    if (name === 'get') return run(walk, each(args.slice(0, 1), 'read'), site, frame)
    if (name === 'getAll') return run(walk, each(args.filter(arg => arg.kind !== 'object'), 'read'), site, frame)
    const write = adminWrites.get(name)
    if (write && name !== 'add') {
      record(walk, each(args.slice(0, 1), name === 'set' && merges(args[2], frame) ? 'update' : write), site, frame)
      return [settle(frame, receiver)]
    }
  }
  if (refMethods.has(name) && (receiver.kind === 'firestore' || name !== 'collectionGroup')) {
    return [settle(frame, reference(name, receiver, args, site))]
  }
  if (receiver.kind === 'firestore-ref') {
    // `count()` and `aggregate()` give a query whose `get()` reads the same collection.
    if (queryMethods.has(name) || name === 'count' || name === 'aggregate') return [settle(frame, receiver)]
    if (name === 'get' || name === 'stream') return run(walk, each([receiver], 'read'), site, frame)
    if (name === 'onSnapshot') return run(walk, each([receiver], 'read'), site, frame, true)
    const write = adminWrites.get(name)
    if (write) return run(walk, each([receiver], write === 'upsert' && name === 'set' && merges(args[1], frame) ? 'update' : write), site, frame)
  }
  if (receiver.kind === 'firestore' && !receiver.transaction) {
    if (name === 'runTransaction') return transaction(walk, args[0], site, frame, observe)
    if (name === 'batch') return newBatch(walk, site, frame)
    if (name === 'getAll') return run(walk, each(args.filter(arg => arg.kind !== 'object'), 'read'), site, frame)
    if (name === 'recursiveDelete') return run(walk, each(args.slice(0, 1), 'delete'), site, frame)
  }
  walk.reportData(site, 'firestore.call', unfollowed.get(name) ?? 'Unknown Firestore method ' + name, frame)
  return [settle(frame, unknown)]
}
