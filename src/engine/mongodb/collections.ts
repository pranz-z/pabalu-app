import { createHash } from 'node:crypto'
import { Node, SyntaxKind, type Project } from 'ts-morph'
import type { Diagnostic, Field, Model, Relation } from '../../shared/index.js'
import { location } from '../project/compiler.js'
import { staticKey, strip } from '../project/syntax.js'
import { collectionOf, staticHandle } from './handles.js'
import { readMongoose, type MongooseModel } from './schema.js'

export interface MongoContext {
  /** Collection name → model name shown (a Mongoose model's, when one stores the collection). */
  collections: Map<string, string>
  /** Mongoose model name → the model. */
  mongoose: Map<string, MongooseModel>
  /** Mongoose model name → model name shown (with " (MongoDB)" when another reader has the name). */
  names: Map<string, string>
  /** Collection name → the Mongoose model names that store it, when more than one does: driver calls on it have no model. */
  shared: Map<string, string[]>
  /** Mongoose model names defined more than once. */
  duplicates: Set<string>
  /** Calls that only make a client, database or collection handle (`client.connect()`): the trace follows handles from here. */
  setup: Node[]
}

/** Driver methods whose first argument is a filter, a document, or a list of documents. */
const filterFirst = new Set(['find', 'findOne', 'countDocuments', 'distinct', 'deleteOne', 'deleteMany', 'updateOne', 'updateMany', 'replaceOne',
  'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete', 'aggregate'])
const updateSecond = new Set(['updateOne', 'updateMany', 'findOneAndUpdate'])
const documentSecond = new Set(['replaceOne', 'findOneAndReplace'])

/** Top-level field names of a filter or document; update operators (`$set`) give their own keys; `$or` and the like give none. */
function keys(node: Node | undefined, operators = false): string[] {
  const value = node && strip(node)
  if (!value || !Node.isObjectLiteralExpression(value)) return []
  return value.getProperties().flatMap(item => {
    if (!Node.isPropertyAssignment(item) && !Node.isShorthandPropertyAssignment(item)) return []
    const key = staticKey(item.getNameNode())
    if (key === undefined) return []
    if (!key.startsWith('$')) return [key]
    return operators && Node.isPropertyAssignment(item) ? keys(item.getInitializerOrThrow()) : []
  })
}

/** Why driver calls on a collection that several Mongoose models store have no model. */
export function sharedReason(collection: string, owners: string[]): string {
  const count = owners.length === 2 ? 'two' : String(owners.length)
  return `The MongoDB collection ${collection} is stored by ${count} Mongoose models, ${owners.slice(0, -1).join(', ')} and ${owners.at(-1)}`
}

/** Mongoose models and driver collections, named and given fields before the walk. */
export function readMongo(project: Project, diagnostics: Diagnostic[], taken: ReadonlySet<string>): { models: Model[]; relations: Relation[]; context: MongoContext; symbolHashes: Record<string, string>; schemaSources: string[] } {
  const { models: mongoose, duplicates } = readMongoose(project, diagnostics)
  const owned = new Map(mongoose.map(model => [model.collection, model.name]))
  const order: { name: string; file: string; line: number }[] = []
  const setup: Node[] = []
  const fields = new Map<string, Map<string, Field>>()
  const addField = (collection: string, name: string, at: { file: string; line: number }) => {
    if (owned.has(collection) || name === '_id') return
    const known = fields.get(collection) ?? new Map<string, Field>()
    if (!known.has(name)) known.set(name, { name, type: 'unknown', optional: true, list: false, ...at, seen: 'code' })
    fields.set(collection, known)
  }
  const sources = project.getSourceFiles().filter(source => !source.isDeclarationFile())
    .sort((a, b) => a.getFilePath().localeCompare(b.getFilePath()))
  for (const source of sources) {
    for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = strip(call.getExpression())
      if (!Node.isPropertyAccessExpression(callee)) continue
      const method = callee.getName()
      const at = location(call)
      if (['connect', 'db', 'collection', 'getClient'].includes(method) && staticHandle(call)) setup.push(call)
      if (method === 'collection') {
        const name = collectionOf(call)
        if (name && !order.some(item => item.name === name)) order.push({ name, ...at })
        continue
      }
      const receiver = strip(callee.getExpression())
      if (method === 'sort' && Node.isCallExpression(receiver)) {
        const inner = strip(receiver.getExpression())
        const target = Node.isPropertyAccessExpression(inner) && inner.getName() === 'find' ? collectionOf(inner.getExpression()) : undefined
        if (target) for (const key of keys(call.getArguments()[0])) addField(target, key, at)
        continue
      }
      if (!filterFirst.has(method) && method !== 'insertOne' && method !== 'insertMany') continue
      const target = collectionOf(receiver)
      if (!target) continue
      const [first, second] = call.getArguments()
      if (method === 'insertMany') {
        const list = first && strip(first)
        if (list && Node.isArrayLiteralExpression(list)) for (const item of list.getElements()) for (const key of keys(item)) addField(target, key, at)
      } else if (method !== 'aggregate') {
        for (const key of keys(first)) addField(target, key, at)
      }
      if (updateSecond.has(method)) for (const key of keys(second, true)) addField(target, key, at)
      if (documentSecond.has(method)) for (const key of keys(second)) addField(target, key, at)
    }
  }

  const names = new Map<string, string>()
  const shown = (name: string, at: { file: string; line: number }) => {
    if (!taken.has(name)) return name
    const renamed = name + ' (MongoDB)'
    diagnostics.push({ ...at, message: `The MongoDB model ${name} has the same name as another model, so it is shown as ${renamed}` })
    return renamed
  }
  const collections = new Map<string, string>()
  const models: Model[] = []
  const shared = new Map<string, string[]>()
  for (const model of mongoose) {
    const at = location(model.site)
    const name = shown(model.name, at)
    names.set(model.name, name)
    const others = mongoose.filter(item => item.collection === model.collection)
    if (others.length > 1) {
      // Which model a driver call on the collection means can't be told, so none is drawn; the models themselves still resolve.
      const owners = others.map(item => item.name)
      shared.set(model.collection, owners)
      if (model === others[1]) diagnostics.push({ ...at, message: sharedReason(model.collection, owners) + '. Pabalu draws no edge for driver calls on it.' })
    } else collections.set(model.collection, name)
    models.push({ name, kind: 'model', store: 'mongodb', ...at, fields: model.fields })
  }
  for (const item of order) {
    if (owned.has(item.name)) continue
    const name = shown(item.name, item)
    collections.set(item.name, name)
    const key: Field = { name: '_id', type: 'ObjectId', optional: false, list: false, key: true, file: item.file, line: item.line }
    models.push({ name, kind: 'model', store: 'mongodb', noSchema: true, file: item.file, line: item.line, fields: [key, ...(fields.get(item.name)?.values() ?? [])] })
  }
  const relations: Relation[] = []
  for (const model of mongoose) for (const [field, to] of model.refs) {
    const at = model.fields.find(item => item.name === field) ?? location(model.site)
    if (!names.has(to)) {
      diagnostics.push({ file: at.file, line: at.line, message: `The Mongoose ref ${to} on ${model.name}.${field} names no model Pabalu found` })
      continue
    }
    relations.push({ from: names.get(model.name)!, field, to: names.get(to)!, file: at.file, line: at.line })
  }
  // A collection's hash is its name, where it is stored and its fields, so an added, dropped or retyped field changes it and a moved line does not.
  const symbolHashes: Record<string, string> = Object.create(null)
  const stores = new Map(mongoose.map(model => [names.get(model.name), model.collection]))
  for (const model of models) symbolHashes[model.file + '#' + model.name] = createHash('sha256')
    .update(JSON.stringify([model.name, stores.get(model.name) ?? null, model.fields.map(({ file: _file, line: _line, ...field }) => field)])).digest('hex')
  // The files that define a Mongoose model or its schema: a feature that uses MongoDB changes its hash when one of them does.
  const schemaSources = [...new Set(mongoose.flatMap(model => [model.site, model.schemaSite].flatMap(node => node ? [location(node).file] : [])))].sort()
  return { models, relations, symbolHashes, schemaSources, context: { collections, shared, mongoose: new Map(mongoose.map(model => [model.name, model])), names, duplicates, setup } }
}
