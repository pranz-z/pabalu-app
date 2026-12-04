import type { Node } from 'ts-morph'
import type { Walker } from '../analysis/walker.js'
import { data, promise, settle, unknown, type Frame, type Value } from '../analysis/values.js'
import { collectionOf, staticHandle, staticModel } from './handles.js'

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
  if (handle === 'collection') return collectionValue(walk, collectionOf(site), site)
}

/** A call to a function or constructor from `mongoose` or `mongodb`. */
export function mongoFunction(walk: Walker, target: Value, args: Value[], site: Node, frame: Frame, construct: boolean): Frame[] | undefined {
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
  if (external.module === 'mongoose' && name === 'model') {
    walk.covered.add(site)
    return [settle(frame, modelValue(walk, text(args[0]), site))]
  }
}

/** A property read on a MongoDB value. Methods are judged when they are called. */
export function mongoMember(walk: Walker, receiver: Mongo, key: string | undefined, site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  if (receiver.kind === 'mongo-models') return [settle(frame, modelValue(walk, key, site))]
  if (receiver.kind === 'mongo-db' && receiver.connection && key === 'db') return [settle(frame, { kind: 'mongo-db' })]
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

/** A method called on a MongoDB value. */
export function mongoMethod(walk: Walker, receiver: Mongo, name: string, args: Value[], site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  if (receiver.kind === 'mongo-client') {
    if (name === 'db') return [settle(frame, { kind: 'mongo-db' })]
    if (name === 'connect') return [settle(frame, promise(frame, receiver))]
    if (name === 'close') return [settle(frame, promise(frame, data))]
  }
  if (receiver.kind === 'mongo-db') {
    if (name === 'collection') return [settle(frame, collectionValue(walk, text(args[0]), site))]
    if (receiver.connection && name === 'model') return [settle(frame, modelValue(walk, text(args[0]), site))]
    if (receiver.connection && name === 'getClient') return [settle(frame, { kind: 'mongo-client' })]
  }
  if (receiver.kind === 'mongo-model' && receiver.model === undefined) {
    walk.reportData(site, 'Cannot resolve the Mongoose model' + (receiver.lookup ? ' ' + receiver.lookup : ''), frame)
    return [settle(frame, unknown)]
  }
  walk.reportData(site, 'Unknown MongoDB method ' + name, frame)
  return [settle(frame, unknown)]
}
