import { Node, SyntaxKind, type Project } from 'ts-morph'
import type { Diagnostic, Field } from '../../shared/index.js'
import { location } from '../project/compiler.js'
import { constInitializer, definition, staticKey, staticString, strip } from '../project/syntax.js'
import { mongooseConnection, mongooseName } from './modules.js'
import { collectionName } from './pluralize.js'

export interface Hook { name: string; when: 'pre' | 'post'; fn: Node; document?: boolean; query?: boolean }
export interface MongooseModel {
  name: string
  collection: string
  site: Node
  /** The `new Schema(...)` the model was made from, when Pabalu found it. */
  schemaSite?: Node
  fields: Field[]
  refs: [field: string, to: string][]
  hooks: Hook[]
  openHooks: boolean
}

const knownTypes = new Set(['String', 'Number', 'Boolean', 'Date', 'Buffer', 'ObjectId', 'Mixed', 'Map', 'Decimal128', 'BigInt', 'UUID', 'Double', 'Int32', 'Array'])

/** A `model('Name', schema[, 'collection'])` call on Mongoose, with its name fixed statically. */
export function modelCall(node: Node): { name: string; schema?: Node; collection?: string } | undefined {
  const call = strip(node)
  if (!Node.isCallExpression(call)) return
  const callee = strip(call.getExpression())
  const isModel = mongooseName(callee, 'model') ||
    (Node.isPropertyAccessExpression(callee) && callee.getName() === 'model' && mongooseConnection(callee.getExpression()))
  if (!isModel) return
  const [first, schema, collection] = call.getArguments()
  const name = first && staticString(first)
  if (!name || !schema) return
  return { name, schema, collection: collection && staticString(collection) }
}

/** The `new Schema(...)` a value stands for: inline, a `const`, or an imported `const`. */
function schemaOf(node: Node, depth = 0): import('ts-morph').NewExpression | undefined {
  if (depth > 8) return
  const value = strip(node)
  if (Node.isNewExpression(value) && mongooseName(value.getExpression(), 'Schema')) return value
  if (Node.isIdentifier(value)) {
    const init = constInitializer(value)
    return init && schemaOf(init, depth + 1)
  }
}

function typeName(node: Node): string {
  const value = strip(node)
  const text = Node.isStringLiteral(value) || Node.isNoSubstitutionTemplateLiteral(value) ? value.getLiteralText()
    : Node.isIdentifier(value) ? value.getText()
    : Node.isPropertyAccessExpression(value) ? value.getName()
    : undefined
  if (text === 'Object') return 'Mixed'
  if (Node.isObjectLiteralExpression(value) && !value.getProperties().length) return 'Mixed'
  return text && knownTypes.has(text) ? text : text === 'ObjectID' ? 'ObjectId' : 'unknown'
}

const property = (object: import('ts-morph').ObjectLiteralExpression, name: string) => {
  const found = object.getProperty(name)
  return found && Node.isPropertyAssignment(found) ? strip(found.getInitializerOrThrow()) : undefined
}

const isTrue = (node: Node | undefined) => !!node && (node.getKind() === SyntaxKind.TrueKeyword ||
  (Node.isArrayLiteralExpression(node) && node.getElements()[0]?.getKind() === SyntaxKind.TrueKeyword))

interface Reading { fields: Field[]; refs: [string, string][]; complete: boolean }

/** Reads one path's definition into fields under `name`. */
function readPath(name: string, definitionNode: Node, at: Node, list: boolean, out: Reading, models: ReadonlySet<string>, depth: number) {
  const value = strip(definitionNode)
  const push = (type: string, extra: Partial<Field> = {}) => out.fields.push({ name, type, optional: true, list, ...location(at), ...extra })
  if (Node.isArrayLiteralExpression(value)) {
    const [element] = value.getElements()
    if (!element) return push('Mixed', { list: true })
    return readPath(name, element, at, true, out, models, depth + 1)
  }
  const nested = schemaOf(value)
  if (nested) return readObject(name + '.', nested.getArguments()[0], out, models, list, depth + 1)
  if (Node.isObjectLiteralExpression(value) && value.getProperties().length) {
    const type = property(value, 'type')
    if (!type) return readObject(name + '.', value, out, models, list, depth + 1)
    const typed = Node.isArrayLiteralExpression(type)
    const inner = typed ? type.getElements()[0] : type
    if (inner && (schemaOf(inner) || (Node.isObjectLiteralExpression(strip(inner)) && (strip(inner) as import('ts-morph').ObjectLiteralExpression).getProperties().length))) {
      readPath(name, inner, at, list || typed, out, models, depth + 1)
    } else {
      const ref = property(value, 'ref')
      const target = ref && (staticString(ref) ?? refModel(ref))
      if (target) out.refs.push([name, target])
      const fallback = property(value, 'default')
      push(inner ? typeName(inner) : 'Mixed', {
        list: list || typed,
        ...(isTrue(property(value, 'required')) && { optional: false }),
        ...(target && { foreignKey: true }),
        ...(fallback && { default: fallback.getText() }),
      })
    }
    return
  }
  push(typeName(value))
}

/** A `ref` given as a model value: `ref: User` where `User` is a model call. */
function refModel(node: Node): string | undefined {
  const value = strip(node)
  const init = Node.isIdentifier(value) ? constInitializer(value) : undefined
  return init ? modelCall(init)?.name : undefined
}

function readObject(prefix: string, node: Node | undefined, out: Reading, models: ReadonlySet<string>, list = false, depth = 0) {
  const object = node && strip(node)
  if (depth > 8 || !object || !Node.isObjectLiteralExpression(object)) {
    out.complete = false
    return
  }
  for (const item of object.getProperties()) {
    if (!Node.isPropertyAssignment(item)) {
      out.complete = false
      continue
    }
    const key = staticKey(item.getNameNode())
    if (key === undefined) {
      out.complete = false
      continue
    }
    readPath(prefix + key, item.getInitializerOrThrow(), item, list, out, models, depth)
  }
}

/** Hooks on a schema declaration: `schema.pre(name, [options,] fn)` and `schema.post(...)`. */
function hookCalls(project: Project): Map<Node, import('ts-morph').CallExpression[]> {
  const found = new Map<Node, import('ts-morph').CallExpression[]>()
  for (const source of project.getSourceFiles()) {
    if (!source.getFullText().includes('mongoose')) continue
    for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression()
      if (!Node.isPropertyAccessExpression(callee) || !['pre', 'post'].includes(callee.getName())) continue
      const base = strip(callee.getExpression())
      const declaration = Node.isIdentifier(base) ? definition(base) : undefined
      if (!declaration) continue
      found.set(declaration, [...found.get(declaration) ?? [], call])
    }
  }
  return found
}

function readHooks(calls: import('ts-morph').CallExpression[]): { hooks: Hook[]; open: boolean } {
  const hooks: Hook[] = []
  let open = false
  for (const call of calls) {
    const when = (call.getExpression() as import('ts-morph').PropertyAccessExpression).getName() as 'pre' | 'post'
    const args = call.getArguments()
    const fn = args.at(-1)
    const names = args[0] && strip(args[0])
    const options = args.length > 2 && Node.isObjectLiteralExpression(strip(args[1])) ? strip(args[1]) as import('ts-morph').ObjectLiteralExpression : undefined
    const flag = (key: string) => {
      const item = options && property(options, key)
      return item ? item.getKind() === SyntaxKind.TrueKeyword : undefined
    }
    const list = names && Node.isArrayLiteralExpression(names) ? names.getElements() : names ? [names] : []
    const literal = list.map(item => staticString(item))
    if (!fn || !list.length || literal.some(item => item === undefined)) {
      open = true
      continue
    }
    for (const name of literal as string[]) hooks.push({ name, when, fn, ...(flag('document') !== undefined && { document: flag('document') }), ...(flag('query') !== undefined && { query: flag('query') }) })
  }
  return { hooks, open }
}

const optionOf = (schema: import('ts-morph').NewExpression | undefined, key: string) => {
  const options = schema?.getArguments()[1]
  const object = options && strip(options)
  return object && Node.isObjectLiteralExpression(object) ? property(object, key) : undefined
}

/** Every Mongoose model the code defines, with its schema's fields, refs and hooks, in file-path order. */
export function readMongoose(project: Project, diagnostics: Diagnostic[]): { models: MongooseModel[]; duplicates: Set<string> } {
  const sources = project.getSourceFiles().filter(source => !source.isDeclarationFile() && source.getFullText().includes('mongoose'))
    .sort((a, b) => a.getFilePath().localeCompare(b.getFilePath()))
  const calls = sources.flatMap(source => source.getDescendantsOfKind(SyntaxKind.CallExpression).flatMap(call => {
    const found = modelCall(call)
    return found ? [{ call, ...found }] : []
  }))
  const names = new Set(calls.map(item => item.name))
  const hooks = hookCalls(project)
  const models: MongooseModel[] = []
  const duplicates = new Set<string>()
  for (const { call, name, schema, collection } of calls) {
    const first = models.find(item => item.name === name)
    if (first) {
      duplicates.add(name)
      const at = location(first.site), again = location(call)
      diagnostics.push({ ...again, message: `The Mongoose model ${name} is defined twice (${at.file}:${at.line} and ${again.file}:${again.line}). Pabalu uses the first.` })
      continue
    }
    const definitionNode = schema && schemaOf(schema)
    const out: Reading = { fields: [], refs: [], complete: true }
    if (definitionNode) readObject('', definitionNode.getArguments()[0], out, names)
    else out.complete = false
    if (!out.complete) diagnostics.push({ ...location(call), message: `Pabalu couldn't read every field of the ${name} schema` })
    const fields: Field[] = []
    const id = optionOf(definitionNode, '_id')
    if (definitionNode && id?.getKind() !== SyntaxKind.FalseKeyword) fields.push({ name: '_id', type: 'ObjectId', optional: false, list: false, key: true, ...location(definitionNode) })
    fields.push(...out.fields.filter(field => field.name !== '_id'))
    const timestamps = optionOf(definitionNode, 'timestamps')
    if (timestamps && definitionNode) {
      const custom = Node.isObjectLiteralExpression(timestamps) ? timestamps : undefined
      const named = (key: string) => {
        const item = custom && property(custom, key)
        if (!custom) return key
        if (!item) return key
        if (item.getKind() === SyntaxKind.FalseKeyword) return undefined
        return staticString(item) ?? key
      }
      if (timestamps.getKind() === SyntaxKind.TrueKeyword || custom) {
        for (const key of ['createdAt', 'updatedAt']) {
          const field = named(key)
          if (field) fields.push({ name: field, type: 'Date', optional: true, list: false, ...location(timestamps) })
        }
      }
    }
    const declaration = schema && Node.isIdentifier(strip(schema)) ? definition(strip(schema)) : undefined
    const found = readHooks(declaration ? hooks.get(declaration) ?? [] : [])
    const stored = optionOf(definitionNode, 'collection')
    models.push({
      name, site: call, ...(definitionNode && { schemaSite: definitionNode }), fields, refs: out.refs, hooks: found.hooks, openHooks: found.open,
      collection: collection ?? (stored && staticString(stored)) ?? collectionName(name),
    })
  }
  return { models, duplicates }
}
