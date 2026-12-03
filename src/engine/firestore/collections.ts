import { Node, SyntaxKind, type CallExpression, type Project, type SourceFile } from 'ts-morph'
import type { Field, Model, ProjectFacts, Relation } from '../../shared/index.js'
import { location } from '../project/compiler.js'
import { directive, staticKey, unwrap } from '../project/syntax.js'
import { firebasePaths, readIndexes, readRules } from './rules.js'
import { moduleSite } from './modules.js'

/** Modules whose exported functions build or run Firestore references (the web SDK's function style). */
export const webModules = new Set(['firebase/firestore', 'firebase/firestore/lite'])
const adminModules = new Set(['firebase-admin/firestore', '@google-cloud/firestore'])
export const refMethods = new Set(['collection', 'doc', 'collectionGroup'])
export const queryMethods = new Set(['where', 'orderBy', 'limit', 'limitToLast', 'startAt', 'startAfter', 'endAt', 'endBefore', 'offset', 'select', 'withConverter'])
const writeFunctions = new Set(['addDoc', 'setDoc', 'updateDoc'])
const writeMethods = new Set(['add', 'set', 'update', 'create'])

/** A Firestore reference found without the walker: path segments with `{id}` for document ids, or a collection group. */
export interface StaticRef { segments: string[]; doc: boolean; group?: string }

function webFunction(node: Node, names?: Set<string>): string | undefined {
  const site = moduleSite(unwrap(node))
  return site && webModules.has(site.module) && (!names || names.has(site.name)) ? site.name : undefined
}

/** The declaration a name stands for, through imports. */
function definition(node: Node): Node | undefined {
  let symbol = node.getSymbol()
  if (symbol?.isAlias()) symbol = symbol.getAliasedSymbol()
  return symbol?.getDeclarations()[0]
}

function constInitializer(node: Node): Node | undefined {
  const declaration = definition(node)
  if (!declaration || !Node.isVariableDeclaration(declaration)) return
  if (declaration.getFirstAncestorByKind(SyntaxKind.VariableDeclarationList)?.getDeclarationKind() !== 'const') return
  const init = declaration.getInitializer()
  return init && unwrap(init)
}

function strip(node: Node): Node {
  let current = unwrap(node)
  // Awaiting a reference gives the same reference.
  while (Node.isAsExpression(current) || Node.isSatisfiesExpression(current) || Node.isParenthesizedExpression(current) || Node.isNonNullExpression(current) || Node.isAwaitExpression(current)) current = unwrap(current.getExpression())
  return current
}

/** A string the code fixes statically: a literal, a `const` holding one, or a property of a `const` object of them. */
export function staticString(node: Node, depth = 0): string | undefined {
  if (depth > 8) return
  const value = strip(node)
  if (Node.isStringLiteral(value) || Node.isNoSubstitutionTemplateLiteral(value)) return value.getLiteralText()
  if (Node.isIdentifier(value)) {
    const init = constInitializer(value)
    return init && staticString(init, depth + 1)
  }
  if (Node.isPropertyAccessExpression(value) || Node.isElementAccessExpression(value)) {
    const key = Node.isPropertyAccessExpression(value) ? value.getName() : (() => { const arg = value.getArgumentExpression(); return arg && staticString(arg, depth + 1) })()
    const base = strip(value.getExpression())
    const object = Node.isIdentifier(base) ? constInitializer(base) : undefined
    const target = object && strip(object)
    if (!key || !target || !Node.isObjectLiteralExpression(target)) return
    const property = target.getProperty(key)
    if (property && Node.isPropertyAssignment(property)) return staticString(property.getInitializerOrThrow(), depth + 1)
  }
}

/** True for a Firestore database handle the code makes statically visible. */
export function isHandle(node: Node, depth = 0): boolean {
  if (depth > 8) return false
  const value = strip(Node.isAwaitExpression(unwrap(node)) ? (unwrap(node) as import('ts-morph').AwaitExpression).getExpression() : node)
  if (Node.isIdentifier(value)) {
    const init = constInitializer(value)
    return !!init && isHandle(init, depth + 1)
  }
  if (Node.isCallExpression(value)) {
    const callee = strip(value.getExpression())
    const site = moduleSite(callee)
    if (site && (webModules.has(site.module) || site.module === 'firebase-admin/firestore') && (site.name === 'getFirestore' || site.name === 'initializeFirestore')) return true
    if (Node.isPropertyAccessExpression(callee) && callee.getName() === 'firestore') {
      const base = moduleSite(strip(callee.getExpression()))
      return base?.module === 'firebase-admin' && (base.name === 'default' || base.name === '*')
    }
  }
  if (Node.isNewExpression(value)) {
    const site = moduleSite(strip(value.getExpression()))
    return site?.module === '@google-cloud/firestore' && site.name === 'Firestore'
  }
  return false
}

/** Adds path parts to a base path. Collection names must be static; document ids become `{id}`. */
function extend(base: string[], parts: Node[]): string[] | undefined {
  const segments = [...base]
  for (const part of parts) {
    const text = staticString(part)
    const pieces = text === undefined ? [undefined] : text.split('/').filter(Boolean)
    for (const piece of pieces) {
      if (segments.length % 2 === 0) {
        if (piece === undefined) return
        segments.push(piece)
      } else segments.push('{id}')
    }
  }
  return segments
}

/** The reference an expression statically stands for, in either SDK style. */
export function staticRef(node: Node, depth = 0): StaticRef | undefined {
  if (depth > 12) return
  const value = strip(node)
  if (Node.isIdentifier(value)) {
    const init = constInitializer(value)
    return init ? staticRef(init, depth + 1) : undefined
  }
  if (!Node.isCallExpression(value)) return
  const callee = strip(value.getExpression())
  const args = value.getArguments()
  const name = webFunction(callee)
  if (name) {
    if (name === 'query') return args[0] && staticRef(args[0], depth + 1)
    if (!refMethods.has(name) || !args[0]) return
    return build(name, args[0], args.slice(1), depth)
  }
  if (Node.isPropertyAccessExpression(callee)) {
    const method = callee.getName()
    if (refMethods.has(method)) return build(method, callee.getExpression(), args, depth)
    if (queryMethods.has(method)) return staticRef(callee.getExpression(), depth + 1)
  }
}

function build(method: string, base: Node, parts: Node[], depth: number): StaticRef | undefined {
  if (method === 'collectionGroup') {
    const group = parts[0] && staticString(parts[0])
    return group && !group.includes('/') && isHandle(base) ? { segments: [], doc: false, group } : undefined
  }
  const from = isHandle(base) ? { segments: [] as string[], doc: true } : staticRef(base, depth + 1)
  if (!from || from.group) return
  // `doc(collectionRef)` with no path is a new document with a generated id.
  const segments = method === 'doc' && !parts.length && !from.doc ? [...from.segments, '{id}'] : extend(from.segments, parts)
  if (!segments || !segments.length) return
  const doc = segments.length % 2 === 0
  if ((method === 'collection' && doc) || (method === 'doc' && !doc)) return
  return { segments, doc }
}

/** Collection paths a reference names, outermost first. */
function collectionPaths(segments: string[]) {
  const paths: string[] = []
  for (let index = 0; index < segments.length; index += 2) paths.push(segments.slice(0, index + 1).join('/'))
  return paths
}

const pathOf = (ref: StaticRef) => ref.segments.slice(0, ref.segments.length - (ref.doc ? 1 : 0)).join('/')

function objectKeys(node: Node): string[] {
  const value = strip(node)
  if (!Node.isObjectLiteralExpression(value)) return []
  return value.getProperties().flatMap(property => {
    if (!Node.isPropertyAssignment(property) && !Node.isShorthandPropertyAssignment(property)) return []
    const key = staticKey(property.getNameNode())
    return key ? [key] : []
  })
}

/** Lists Firestore collections and the fields seen for them, before the trace. */
export function readFirestore(project: Project, files: ReadonlyMap<string, string>, diagnostics: ProjectFacts['diagnostics'], taken: Set<string>) {
  const order: { path: string; file: string; line: number }[] = []
  const fields = new Map<string, Map<string, Field>>()
  const groupFields: { group: string; name: string; file: string; line: number }[] = []
  const calls: { file: string; line: number }[] = []
  const addPath = (path: string, file: string, line: number) => { if (!order.some(item => item.path === path)) order.push({ path, file, line }) }
  const addField = (path: string, name: string, at: { file: string; line: number }, seen: 'code' | 'index') => {
    if (!name || name === 'id') return
    const known = fields.get(path) ?? new Map<string, Field>()
    if (!known.has(name)) known.set(name, { name, type: 'unknown', optional: true, list: false, file: at.file, line: at.line, seen })
    fields.set(path, known)
  }
  const fieldTarget = (ref: StaticRef | undefined, name: string | undefined, at: { file: string; line: number }) => {
    if (!ref || !name) return
    if (ref.group) groupFields.push({ group: ref.group, name, ...at })
    else addField(pathOf(ref), name, at, 'code')
  }

  const where = firebasePaths(files)
  if (where.rules) {
    const { collections, problem } = readRules(files.get(where.rules)!, where.rules)
    if (problem) diagnostics.push({ file: where.rules, line: 1, message: problem })
    for (const item of collections) addPath(item.path, item.file, item.line)
  }

  const sources = [...project.getSourceFiles()].sort((a, b) => a.getFilePath().localeCompare(b.getFilePath()))
  const codeOrder: typeof order = []
  for (const source of sources) {
    for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) visit(source, call)
  }
  function visit(source: SourceFile, call: CallExpression) {
    const at = location(call)
    const callee = strip(call.getExpression())
    const args = call.getArguments()
    const fn = webFunction(callee)
    const method = Node.isPropertyAccessExpression(callee) ? callee.getName() : undefined
    const receiver = method ? staticRef((callee as import('ts-morph').PropertyAccessExpression).getExpression()) : undefined
    const onHandle = method ? isHandle((callee as import('ts-morph').PropertyAccessExpression).getExpression()) : false
    const ownRef = staticRef(call)
    if (fn || receiver || onHandle || adminCall(callee)) calls.push(at)
    if (ownRef && !ownRef.group) for (const path of collectionPaths(ownRef.segments)) if (!codeOrder.some(item => item.path === path)) codeOrder.push({ path, ...at })
    if (fn === 'query' && args[0]) {
      const target = staticRef(args[0])
      for (const constraint of args.slice(1)) {
        const inner = strip(constraint)
        if (!Node.isCallExpression(inner)) continue
        const name = webFunction(inner.getExpression(), new Set(['where', 'orderBy']))
        if (name && inner.getArguments()[0]) fieldTarget(target, staticString(inner.getArguments()[0]), location(inner))
      }
    }
    if (method && receiver && (method === 'where' || method === 'orderBy') && args[0]) fieldTarget(receiver, staticString(args[0]), at)
    if (fn && writeFunctions.has(fn) && args[0]) {
      const target = staticRef(args[0])
      if (fn === 'updateDoc' && args[1] && staticString(args[1]) !== undefined) {
        for (let index = 1; index < args.length; index += 2) fieldTarget(target, staticString(args[index]), at)
      } else if (args[1]) for (const key of objectKeys(args[1])) fieldTarget(target, key, at)
    }
    if (method && writeMethods.has(method)) {
      // `ref.set(data)` on a reference, or `batch.set(ref, data)` / `tx.update(ref, data)` with a reference first.
      if (receiver && args[0]) for (const key of objectKeys(args[0])) fieldTarget(receiver, key, at)
      else if (!receiver && args[0] && args[1]) {
        const target = staticRef(args[0])
        if (target) for (const key of objectKeys(args[1])) fieldTarget(target, key, at)
      }
    }
  }
  for (const item of codeOrder) addPath(item.path, item.file, item.line)

  if (where.indexes) {
    const { fields: indexed, problem } = readIndexes(files.get(where.indexes)!, where.indexes)
    if (problem) diagnostics.push({ file: where.indexes, line: 1, message: problem })
    const merged = new Map<string, Map<string, Field>>()
    for (const { path } of order) {
      const own = new Map<string, Field>()
      for (const field of indexed) if (path.split('/').at(-1) === field.collectionId && field.field !== 'id' && !own.has(field.field)) {
        own.set(field.field, { name: field.field, type: 'unknown', optional: true, list: false, file: where.indexes, line: field.line, seen: 'index' })
      }
      for (const [name, field] of fields.get(path) ?? []) if (!own.has(name)) own.set(name, field)
      merged.set(path, own)
    }
    fields.clear()
    for (const [path, value] of merged) fields.set(path, value)
  }
  for (const item of groupFields) for (const { path } of order) if (path.split('/').at(-1) === item.group) addField(path, item.name, item, 'code')

  const paths = new Map<string, string>()
  for (const { path, file, line } of order) {
    const name = taken.has(path) ? path + ' (Firestore)' : path
    if (name !== path) diagnostics.push({ file, line, message: `The Firestore collection ${path} has the same name as another model, so it is shown as ${name}` })
    paths.set(path, name)
  }
  const models: Model[] = order.map(({ path, file, line }) => ({ name: paths.get(path)!, kind: 'model', store: 'firestore', file, line, fields: [...(fields.get(path)?.values() ?? [])] }))
  const relations: Relation[] = order.flatMap(({ path, file, line }) => {
    const parent = path.split('/').slice(0, -2).join('/')
    return parent && paths.has(parent) ? [{ from: paths.get(parent)!, field: '(subcollection)', to: paths.get(path)!, file, line }] : []
  })
  const client = clientFiles(project)
  const places = [...new Set(calls.filter(call => client.has(call.file)).map(call => call.file + ':' + call.line))]
  if (places.length) {
    const [file, line] = places[0].split(/:(?=\d+$)/)
    diagnostics.push({ file, line: Number(line), message: `${places.length} Firestore calls run in client code. Pabalu follows server code, so their reads and writes aren't shown. ${places.slice(0, 5).join(', ')}` })
  }
  return { models, relations, paths, calls, schemaFiles: [where.rules, where.indexes].filter((item): item is string => !!item) }
}

/**
 * Files that only run in the browser: a `'use client'` file, or one that only client files import.
 * Decided from the code before the trace, so the answer doesn't depend on which features ran where.
 */
function clientFiles(project: Project): Set<string> {
  const sources = project.getSourceFiles().filter(source => !source.isDeclarationFile())
  const client = new Set(sources.filter(source => directive(source, 'use client')))
  for (let changed = true; changed;) {
    changed = false
    for (const source of sources) {
      if (client.has(source) || directive(source, 'use server')) continue
      const importers = source.getReferencingSourceFiles().filter(item => !item.isDeclarationFile())
      if (importers.length && importers.every(item => client.has(item))) {
        client.add(source)
        changed = true
      }
    }
  }
  return new Set([...client].map(source => location(source).file))
}

/** A call on the Admin SDK's handle or namespace, such as `admin.firestore()`. */
function adminCall(callee: Node) {
  const site = moduleSite(callee)
  return !!site && (adminModules.has(site.module) || (site.module === 'firebase-admin' && site.name === 'firestore'))
}
