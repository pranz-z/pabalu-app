import type { Node } from 'ts-morph'
import type { Walker } from '../analysis/walker.js'
import { data, settle, unknown, type Frame, type Value } from '../analysis/values.js'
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

/** A call to a Firestore function or constructor: the handle, a reference, or a value that only builds data. */
export function firestoreFunction(walk: Walker, target: Value, args: Value[], site: Node, frame: Frame, construct: boolean): Frame[] | undefined {
  if (target.kind !== 'external' || !target.module) return
  if (firestoreFactory(target.module, target.name, construct)) {
    walk.covered.add(site)
    return [settle(frame, { kind: 'firestore' })]
  }
  if (!webModules.has(target.module) || !target.name) return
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
  if (receiver.kind === 'firestore-ref' && queryMethods.has(name)) return [settle(frame, receiver)]
  walk.reportData(site, 'Unknown Firestore method ' + name, frame)
  return [settle(frame, unknown)]
}
