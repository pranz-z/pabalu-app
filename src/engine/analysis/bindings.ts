import { optionsFor, virtualRoot } from '../project/compiler.js'
import { drizzleFactory } from '../drizzle/client.js'
import { tableKey } from '../drizzle/schema.js'
import { Node, SyntaxKind, type BindingName, type BindingElement, type ArrayBindingPattern, type ObjectBindingPattern } from 'ts-morph'
import { annotatedTransaction, prismaModule } from '../project/prisma.js'
import { accessedKey, bindingSource, functionNode, importSite, references, staticKey, unwrap, type FunctionNode } from '../project/syntax.js'
import { requiredModule, requiredSource } from '../project/commonjs.js'
import { dataFreeModule } from '../sweep/foreign.js'
import { postgresFactory, sqlFactory, typeormFactory, typeormHelper } from '../project/stack.js'
import { queryModule } from '../querybuilder/modules.js'
import { firebasePackage, requireSite } from '../firestore/modules.js'
import { staticMongo } from '../mongodb/calls.js'
import { mongoModule } from '../project/stack.js'
import { annotatedClient, exportedFactory, importedFactory } from '../project/supabase.js'
import type { Walker } from './walker.js'
import { joinValues } from './join.js'
import { fastifyInstance } from './decorators.js'
import { capabilities, clone, empty, properties, settle, shape, unknown, type Frame, type Value } from './values.js'

export const errorBuiltins = new Set(['Error','AggregateError','EvalError','RangeError','ReferenceError','SyntaxError','TypeError','URIError','SuppressedError'])

const builtins = new Set(['Array','ArrayBuffer','BigInt','Boolean','Date',...errorBuiltins,'Function','Intl','JSON',
  'Map','Math','Number','Object','Promise','Reflect','RegExp','Set','String','Symbol',
  'URL','URLSearchParams','WeakMap','WeakSet','FormData','Blob','File','Request',
  'Response','Headers','TextEncoder','TextDecoder','Uint8Array','Buffer','console','crypto','fetch','globalThis','process',
  'structuredClone','setTimeout','setInterval','clearTimeout','clearInterval','queueMicrotask','performance',
  'parseInt','parseFloat','isNaN','isFinite','String','encodeURIComponent','decodeURIComponent','AbortController',
  'atob','btoa','undefined','NaN','Infinity'])

export function identifier(walk: Walker, site: Node, frame: Frame): Frame[] {
  const specifier = importSite(site)
  if (specifier && prismaModule(site, specifier.module, walk.context.generated)) {
    return [settle(frame, { kind: 'external', module: '@prisma/client', name: specifier.name })]
  }
  if (walk.context.mongodb) {
    // Models and handles are fixed by the pre-pass, so the trace uses the same answer.
    const found = staticMongo(walk, site)
    if (found) return [settle(frame, found)]
    // `const mongoose = require('mongoose')` reads like an import.
    const required = specifier ? undefined : requireSite(site)
    if (required && mongoModule(required.module)) return [settle(frame, { kind: 'external', ...required })]
  }
  if (walk.context.sequelize && !specifier) {
    // `const { Sequelize } = require('sequelize')` reads like an import.
    const required = requireSite(site)
    if (required && /^(?:sequelize|sequelize-typescript|@sequelize\/core)$/.test(required.module)) return [settle(frame, { kind: 'external', ...required })]
  }
  if (walk.context.firestore && !specifier) {
    // `const { getFirestore } = require('firebase-admin/firestore')` reads like an import.
    const required = requireSite(site)
    if (required && firebasePackage(required.module)) return [settle(frame, { kind: 'external', ...required })]
  }
  const rawFactory = (walk.context.postgres && importedFactory(site, postgresFactory)) || (walk.context.sql && importedFactory(site, sqlFactory)) || (walk.context.typeorm && importedFactory(site, (module, name) => module === 'typeorm' && (!!typeormFactory(module, name) || typeormHelper(name)))) || (walk.context.querybuilder && importedFactory(site, module => !!queryModule(module)))
  const drizzle = walk.context.drizzle && importedFactory(site, drizzleFactory)
  if (drizzle) return [settle(frame, { kind:'external', ...drizzle })]
  if (rawFactory) return [settle(frame, { kind:'external', ...rawFactory })]
  // `const x = require('./file')` is an alias to TypeScript, which often can't follow it: read the `require` itself.
  const viaRequire = requiredBinding(site, walk.context.generated)
  if (viaRequire) return walk.resolve(viaRequire, frame)
  const decls = references(site).filter(node => node.getSourceFile().getFilePath().startsWith(virtualRoot + '/'))
  if (decls.length) {
    const selected = decls.find(decl => frame.env.has(decl)) ?? decls.find(decl => functionNode(decl)?.getBody()) ?? decls[0]
    return walk.resolve(selected, frame)
  }
  if (specifier) {
    const factory = walk.context.usesSupabase ? importedFactory(site) : undefined
    if (factory) return [settle(frame, { kind: 'external', ...factory })]
    if (specifier.source) return [settle(frame, { kind: 'namespace', node: specifier.source })]
    const module = specifier.module
    if (!/^(?:\.|\/|[a-z]:)/i.test(module) && !matchesAlias(site, module)) {
      return [settle(frame, { kind: 'external', module, name: specifier.name })]
    }
  }
  const name = site.getText()
  if (!decls.length && !specifier && builtins.has(name)) {
    return [settle(frame, name === 'undefined' ? empty : { kind: 'builtin', name })]
  }
  return [settle(frame, unknown)]
}

function matchesAlias(node: Node, module: string) {
  return Object.keys(optionsFor(node.getProject(), node.getSourceFile().getFilePath()).paths ?? {}).some(key => {
    const star = key.indexOf('*')
    return star >= 0 ? module.startsWith(key.slice(0, star)) && module.endsWith(key.slice(star + 1)) : module === key
  })
}

export function resolveDeclaration(walk: Walker, node: Node, frame: Frame): Frame[] {
  const bound = frame.env.get(node)
  if (bound) return walk.dispatch(node, bound, frame, (value, path) => {
    if (value.kind !== 'unbound') {
      path.env.set(node,value)
      return [settle(path,value)]
    }
    path.env.delete(node)
    return walk.resolve(node,path)
  })
  const fn = functionNode(node)
  const table = walk.context.drizzle?.tables.get(tableKey(node) ?? '')
  if (table) return [settle(frame,{kind:'drizzle-table',model:table})]
  if (fn) return [settle(frame, functionValue(fn,frame))]
  if ((Node.isClassDeclaration(node) || Node.isClassExpression(node))) return [settle(frame, { kind: 'class', node })]
  if (Node.isSourceFile(node)) return [settle(frame, { kind: 'namespace', node })]
  // A module runs once, so `export default new Config()` is one value for every import, like a const.
  if (Node.isExportAssignment(node)) return walk.eval(node.getExpression(), frame).map(path => {
    if (path.kind === 'next' && !walk.spent) path.env.set(node, path.value)
    return path
  })
  if (walk.active.has(node) || walk.active.size >= 45) {
    walk.report(node, 'code.unsupported', 'Recursive binding may reach additional effects', frame)
    return [settle(frame, unknown)]
  }
  const init = Node.isVariableDeclaration(node) || Node.isParameterDeclaration(node) || Node.isPropertyDeclaration(node)
    ? node.getInitializer() : undefined
  const binding = bindingSource(node)
  if (!init && !binding) {
    if (Node.isVariableDeclaration(node) || Node.isParameterDeclaration(node)) return [settle(frame, parameterValue(walk,node))]
    if (Node.isExportSpecifier(node)) {
      const local = node.getLocalTargetDeclarations()[0]
      if (local && (local as Node) !== node) return walk.resolve(local, frame)
      const factory = exportedFactory(node)
      if (factory) return [settle(frame, { kind: 'external', ...factory })]
      const module = node.getExportDeclaration().getModuleSpecifierValue()
      if ((walk.context.postgres && postgresFactory(module, node.getName())) || (walk.context.sql && sqlFactory(module, node.getName())) || (walk.context.typeorm && module === 'typeorm' && (!!typeormFactory(module, node.getName()) || typeormHelper(node.getName())))) {
        return [settle(frame, { kind: 'external', module, name: node.getName() })]
      }
    }
    return [settle(frame, unknown)]
  }
  walk.active.add(node)
  try {
    if (init) return walk.eval(init, frame).map(path => {
      // A value cut short by the limit is worked out again if a later part has steps left.
      if (path.kind === 'next' && !walk.spent) path.env.set(node, path.value)
      return path
    })
    if (binding && Node.isBindingElement(node)) {
      return walk.resolve(binding.owner, frame).flatMap(path => path.kind === 'next' ? bindElement(walk, node, path.value, path) : [path])
    }
    return [settle(frame, unknown)]
  } finally {
    walk.active.delete(node)
  }
}

export function parameterValue(walk: Walker, node: Node): Value {
  if (walk.context.fastify?.parameters.has(node)) return fastifyInstance
  if (annotatedTransaction(node, walk.context.generated)) return { kind: 'client' }
  if (walk.context.usesSupabase && annotatedClient(node)) return { kind: 'supabase', ref: { at: 'client' } }
  return { kind: 'typed', node }
}

export function bindPattern(walk: Walker, owner: Node, name: BindingName, value: Value, frame: Frame): Frame[] {
  frame.env.set(owner, value)
  if (!Node.isArrayBindingPattern(name) && !Node.isObjectBindingPattern(name)) return [settle(frame, value)]
  return walk.dispatch(name,value,frame,(item,path) => destructure(walk,name,item,path))
}

function destructure(walk: Walker, name: ArrayBindingPattern | ObjectBindingPattern, value: Value, frame: Frame) {
  let paths = [frame]
  for (const element of name.getElements()) {
    if (Node.isBindingElement(element)) paths = walk.merge(element,paths.flatMap(path => path.kind === 'next' ? bindElement(walk, element, value, path) : [path]))
  }
  return paths.map(path => path.kind === 'next' ? settle(path, value) : path)
}

function bindElement(walk: Walker, node: BindingElement, owner: Value, frame: Frame) {
  const source = bindingSource(node)
  const key = source?.key
  let inputs: Frame[]
  if (node.getDotDotDotToken()) {
    if (Node.isArrayBindingPattern(node.getParent()) && owner.kind === 'array') {
      inputs = [settle(frame, { kind:'array', entries: owner.entries.slice(Number(key)), open: owner.open })]
    } else {
      const fields = shape(owner, frame)
      const siblings = node.getParent().getElements().flatMap(element => Node.isBindingElement(element) && element !== node ? [bindingSource(element)?.key] : [])
      inputs = [settle(frame, fields ? { kind:'object', props: new Map([...fields].filter(([name]) => !siblings.includes(name))) } : unknown)]
    }
  } else {
    inputs = walk.member(owner, key, node, frame)
  }
  return inputs.flatMap(path => {
    if (path.kind !== 'next') return [path]
    return walk.dispatch(node,path.value,path,(item, start) => {
      const initializer = node.getInitializer()
      const candidates = initializer && item.kind === 'primitive' && item.value === undefined
        ? walk.eval(initializer,start) : [settle(start,item)]
      return candidates.flatMap(candidate => candidate.kind === 'next'
        ? walk.bind(node,node.getNameNode(),candidate.value,candidate) : [candidate])
    })
  })
}

const capturedBindings = new WeakMap<FunctionNode, Set<Node>>()
const scopedBindings = new WeakMap<FunctionNode, Set<Node>>()

export function functionValue(node: FunctionNode, frame: Frame): Extract<Value,{ kind:'fn' }> {
  let referencesInBody = capturedBindings.get(node)
  if (!referencesInBody && frame.env.size) {
    referencesInBody = new Set()
    const bindings = referencesInBody
    node.forEachDescendant(child => {
      if (Node.isIdentifier(child)) for (const decl of references(child)) bindings.add(decl)
    })
    capturedBindings.set(node,referencesInBody)
  }
  const closure = new Map([...frame.env].filter(([decl]) => referencesInBody?.has(decl)))
  return { kind:'fn', node, closure:closure.size ? closure : undefined,
    receiver:Node.isArrowFunction(node) ? frame.receiver : undefined }
}

export function functionScope(node: FunctionNode) {
  let bindings = scopedBindings.get(node)
  if (bindings) return bindings
  const scope = new Set<Node>()
  node.forEachDescendant((child,traversal) => {
    if (functionNode(child)) { traversal.skip(); return }
    if (Node.isVariableDeclaration(child) || Node.isBindingElement(child) || Node.isParameterDeclaration(child)) scope.add(child)
  })
  scopedBindings.set(node,scope)
  return scope
}

export function assign(walk: Walker, target: Node, value: Value, frame: Frame, remove = false): Frame[] {
  if (Node.isIdentifier(target)) {
    const decl = references(target)[0]
    if (decl) frame.env.set(decl, value)
    else walk.report(target, 'assign.dynamic', 'Assignment to an unresolved binding may escape a Prisma effect', frame)
    return [settle(frame, value)]
  }
  if (!Node.isPropertyAccessExpression(target) && !Node.isElementAccessExpression(target)) {
    walk.report(target, 'assign.dynamic', 'Unresolved assignment target', frame)
    return [settle(frame, value)]
  }
  const keyNode = Node.isElementAccessExpression(target) ? target.getArgumentExpression() : undefined
  return walk.eval(target.getExpression(),frame).flatMap(path => {
    if (path.kind !== 'next') return [path]
    const receiver = path.value
    const keys = keyNode ? walk.eval(keyNode,path) : [settle(path,empty)]
    return keys.flatMap(candidate => {
      if (candidate.kind !== 'next') return [candidate]
      return walk.dispatch(target,receiver,candidate,(base, start) =>
        walk.dispatch(target,start.value,start,(computed, keyPath) => {
          const key = accessedKey(target) ?? (computed.kind === 'primitive' && computed.value != null ? String(computed.value) : undefined)
          return writeProperty(walk,target,base,key,value,keyPath,remove)
        }))
    })
  })
}

function writeProperty(walk: Walker, site: Node, receiver: Value, key: string | undefined, value: Value, frame: Frame, remove: boolean): Frame[] {
  const setterCall = (setter: Value, path: Frame) => walk.invoke(setter,[value],site,path,false,receiver)
    .map(result => result.kind === 'next' ? settle(result,value) : result)
  if (receiver.kind === 'object') {
    const fields = new Map(properties(receiver,frame))
    if (key !== undefined) {
      const setter = receiver.setters?.get(key)
      if (setter && !remove && frame.objects.get(receiver)?.get(key) !== empty) return setterCall(setter,frame)
      fields.set(key,value)
      frame.objects.set(receiver,fields)
      return [settle(frame,value)]
    }
    const setters = remove ? [] : [...(receiver.setters ?? [])]
      .filter(([name]) => frame.objects.get(receiver)?.get(name) !== empty).flatMap(([, setter]) => setterCall(setter,clone(frame)))
    for (const [name, previous] of fields) fields.set(name,joinValues([previous,value],() =>
      walk.report(site, 'assign.dynamic', 'Dynamic assignment may hide additional values',frame)))
    frame.objects.set(receiver,fields)
    if (capabilities(value,frame)) walk.report(site, 'assign.dynamic', 'Dynamic assignment may store a Prisma client',frame)
    walk.escapedAssignments.add(site)
    return [settle(frame,value), ...setters]
  }
  if (receiver.kind === 'array') {
    // An index assignment may change the values an alias can subsequently read.
    const fields = new Map(frame.objects.get(receiver))
    const name = key ?? '[dynamic]'
    const previous = fields.get(name)
    fields.set(name, key === undefined && previous ? joinValues([previous,value],() =>
      walk.report(site, 'assign.dynamic', 'Dynamic array assignment may hide additional effects',frame),frame) : value)
    frame.objects.set(receiver,fields)
    if (capabilities(value,frame)) walk.report(site, 'assign.dynamic', 'Array assignment may store a Prisma client',frame)
    walk.escapedAssignments.add(site)
    return [settle(frame,value)]
  }
  if (receiver.kind === 'class' && key !== undefined) {
    const member = receiver.node.getMembers().find(item =>
      'isStatic' in item && item.isStatic() && 'getNameNode' in item && staticKey(item.getNameNode()) === key &&
      (Node.isSetAccessorDeclaration(item) || Node.isPropertyDeclaration(item)))
    if (member && Node.isSetAccessorDeclaration(member) && !remove) {
      return setterCall(functionValue(member,frame),frame)
    }
    if (member && Node.isPropertyDeclaration(member)) {
      frame.env.set(member,value)
      return [settle(frame,value)]
    }
  }
  if (receiver.kind === 'builtin' && receiver.name === 'globalThis' && key !== undefined) {
    frame.globals.set(key,value)
    if (!capabilities(value,frame)) walk.escapedAssignments.add(site)
    return [settle(frame,value)]
  }
  if (capabilities(receiver,frame) || capabilities(value,frame)) {
    walk.report(site, 'assign.property', 'Unresolved property assignment may reach a Prisma client or setter',frame)
  }
  walk.escapedAssignments.add(site)
  return [settle(frame,value)]
}

/** The binding a name comes from when it is `const name = require(...)` or `const { name } = require(...)`, for a project file or a data-free package. */
function requiredBinding(site: Node, generated: ReadonlySet<string>) {
  const own = site.getSymbol()?.getDeclarations()[0]
  if (!own || own === site) return
  const owner = Node.isVariableDeclaration(own) ? own : Node.isBindingElement(own) ? own.getFirstAncestorByKind(SyntaxKind.VariableDeclaration) : undefined
  const init = owner?.getInitializer()
  const specifier = init && requiredModule(unwrap(init))
  if (specifier === undefined) return
  const call = unwrap(init!) as import('ts-morph').CallExpression
  if (prismaModule(call, specifier, generated)) return own
  if (specifier.startsWith('.') ? !requiredSource(call) : !dataFreeModule(specifier)) return
  return own
}
