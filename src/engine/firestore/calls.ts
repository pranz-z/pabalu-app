import type { Node } from 'ts-morph'
import type { Walker } from '../analysis/walker.js'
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
    walk.reportData(site, 'Cannot resolve the Firestore collection', frame)
    return []
  }
  const paths = walk.context.firestore?.paths ?? new Map<string, string>()
  if (ref.group) {
    const found = [...paths].filter(([path]) => path.split('/').at(-1) === ref.group).map(([, model]) => model)
    if (!found.length) walk.reportData(site, `Pabalu found the collection group ${ref.group} only while tracing`, frame)
    return found
  }
  const path = ref.path!.slice(0, ref.doc ? -1 : undefined).join('/')
  const model = paths.get(path)
  if (!model) walk.reportData(site, `Pabalu found the collection ${path} only while tracing`, frame)
  return model ? [model] : []
}

/** Runs a read or a write on references. A running call gives a promise of data and, where failures are caught, a rejected one. */
function run(walk: Walker, refs: Value[], op: string, site: Node, frame: Frame, listen = false): Frame[] {
  walk.covered.add(site)
  walk.queryCalls.add(site)
  const failure = frame.capture && !listen ? clone(frame) : undefined
  for (const ref of refs.flatMap(item => alternatives(item))) {
    for (const model of targets(walk, ref, site, frame)) {
      if (op === 'read') walk.flow.read(site, model, ref.kind === 'firestore-ref' && ref.doc ? 'findUnique' : 'findMany', frame)
      else walk.flow.write(site, model, op, frame)
    }
  }
  if (listen) return [settle(frame, data)]
  const result: Frame[] = [{ ...frame, value: promise(frame, data) }]
  if (failure) result.push({ ...failure, predecessors: frame.predecessors, value: promise(failure, external, true) })
  return result
}

/** A call to a Firestore function or constructor: the handle, a reference, or a value that only builds data. */
export function firestoreFunction(walk: Walker, target: Value, args: Value[], site: Node, frame: Frame, construct: boolean): Frame[] | undefined {
  if (target.kind !== 'external' || !target.module) return
  if (firestoreFactory(target.module, target.name, construct)) {
    walk.covered.add(site)
    return [settle(frame, { kind: 'firestore' })]
  }
  if (!webModules.has(target.module) || !target.name) return
  if (webReads.has(target.name)) return run(walk, args.slice(0, 1), 'read', site, frame)
  if (target.name === 'onSnapshot') return run(walk, args.slice(0, 1), 'read', site, frame, true)
  const write = webWrites.get(target.name)
  if (write) return run(walk, args.slice(0, 1), write === 'upsert' && merges(args[2], frame) ? 'update' : write, site, frame)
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
export function firestoreMethod(walk: Walker, receiver: Store, name: string, args: Value[], site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  if (receiver.kind !== 'firestore-batch' && refMethods.has(name) && (receiver.kind === 'firestore' || name !== 'collectionGroup')) {
    return [settle(frame, reference(name, receiver, args, site))]
  }
  if (receiver.kind === 'firestore-ref') {
    // `count()` and `aggregate()` give a query whose `get()` reads the same collection.
    if (queryMethods.has(name) || name === 'count' || name === 'aggregate') return [settle(frame, receiver)]
    if (name === 'get' || name === 'stream') return run(walk, [receiver], 'read', site, frame)
    if (name === 'onSnapshot') return run(walk, [receiver], 'read', site, frame, true)
    const write = adminWrites.get(name)
    if (write) return run(walk, [receiver], write === 'upsert' && name === 'set' && merges(args[1], frame) ? 'update' : write, site, frame)
  }
  if (receiver.kind === 'firestore') {
    if (name === 'getAll') return run(walk, args.filter(arg => arg.kind !== 'object'), 'read', site, frame)
    if (name === 'recursiveDelete') return run(walk, args.slice(0, 1), 'delete', site, frame)
  }
  walk.reportData(site, unfollowed.get(name) ?? 'Unknown Firestore method ' + name, frame)
  return [settle(frame, unknown)]
}
