import { virtualRoot } from '../project/compiler.js'
import { Node, type BindingName } from 'ts-morph'
import { annotatedTransaction, prismaModule } from '../project/prisma.js'
import { accessedKey, bindingSource, functionNode, importSite, references } from '../project/syntax.js'
import type { Walker } from './walker.js'
import { empty, opaque, properties, settle, shape, unknown, type Frame, type Value } from './values.js'

const builtins = new Set(['Array','ArrayBuffer','BigInt','Boolean','Date','Error','EvalError','Function','Intl','JSON',
  'Map','Math','Number','Object','Promise','RangeError','ReferenceError','Reflect','RegExp','Set','String','Symbol',
  'SyntaxError','TypeError','URIError','URL','URLSearchParams','WeakMap','WeakSet','FormData','Blob','File','Request',
  'Response','Headers','TextEncoder','TextDecoder','Buffer','console','crypto','fetch','globalThis','process',
  'structuredClone','setTimeout','setInterval','clearTimeout','clearInterval','queueMicrotask','performance',
  'parseInt','parseFloat','isNaN','isFinite','String','encodeURIComponent','decodeURIComponent','AbortController',
  'atob','btoa','undefined','NaN','Infinity'])

export function identifier(walk: Walker, site: Node, frame: Frame): Frame[] {
  const specifier = importSite(site)
  if (specifier && prismaModule(site, specifier.module, walk.context.generated)) {
    return [settle(frame, { kind: 'external', module: '@prisma/client', name: specifier.name })]
  }
  const decls = references(site).filter(node => node.getSourceFile().getFilePath().startsWith(virtualRoot + '/'))
  if (decls.length) {
    const selected = decls.find(decl => frame.env.has(decl)) ?? decls.find(decl => functionNode(decl)?.getBody()) ?? decls[0]
    return walk.resolve(selected, frame)
  }
  if (specifier) {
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
  return Object.keys(node.getProject().getCompilerOptions().paths ?? {}).some(key => {
    const star = key.indexOf('*')
    return star >= 0 ? module.startsWith(key.slice(0, star)) && module.endsWith(key.slice(star + 1)) : module === key
  })
}

export function resolveDeclaration(walk: Walker, node: Node, frame: Frame): Frame[] {
  const bound = frame.env.get(node)
  if (bound) return [settle(frame, bound)]
  const fn = functionNode(node)
  if (fn) return [settle(frame, { kind: 'fn', node: fn })]
  if ((Node.isClassDeclaration(node) || Node.isClassExpression(node))) return [settle(frame, { kind: 'class', node })]
  if (Node.isSourceFile(node)) return [settle(frame, { kind: 'namespace', node })]
  if (Node.isExportAssignment(node)) return walk.eval(node.getExpression(), frame)
  if (walk.active.has(node) || walk.active.size >= 45) {
    walk.report(node, 'Recursive binding may reach additional effects', frame)
    return [settle(frame, unknown)]
  }
  const init = Node.isVariableDeclaration(node) || Node.isParameterDeclaration(node) || Node.isPropertyDeclaration(node)
    ? node.getInitializer() : undefined
  const binding = bindingSource(node)
  if (!init && !binding) {
    if (Node.isVariableDeclaration(node) || Node.isParameterDeclaration(node)) return [settle(frame, parameterValue(walk,node))]
    if (Node.isExportSpecifier(node)) {
      const local = node.getLocalTargetDeclarations()[0]
      if (local) return walk.resolve(local, frame)
    }
    return [settle(frame, unknown)]
  }
  walk.active.add(node)
  try {
    if (init) return walk.eval(init, frame).map(path => {
      if (path.kind === 'next') path.env.set(node, path.value)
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
  if (annotatedTransaction(node, walk.context.generated)) return { kind: 'client' }
  return { kind: 'typed', node }
}

export function bindPattern(walk: Walker, owner: Node, name: BindingName, value: Value, frame: Frame): Frame[] {
  frame.env.set(owner, value)
  if (!Node.isArrayBindingPattern(name) && !Node.isObjectBindingPattern(name)) return [settle(frame, value)]
  let paths = [frame]
  for (const element of name.getElements()) {
    if (Node.isBindingElement(element)) paths = paths.flatMap(path => path.kind === 'next' ? bindElement(walk, element, value, path) : [path])
  }
  return paths.map(path => path.kind === 'next' ? settle(path, value) : path)
}

function bindElement(walk: Walker, node: import('ts-morph').BindingElement, owner: Value, frame: Frame) {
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
    const initializer = node.getInitializer()
    const candidates = initializer && path.value.kind === 'primitive' && path.value.value === undefined ? walk.eval(initializer, path) : [path]
    return candidates.flatMap(candidate => candidate.kind === 'next' ? walk.bind(node, node.getNameNode(), candidate.value, candidate) : [candidate])
  })
}

export function assign(walk: Walker, target: Node, value: Value, frame: Frame): Frame[] {
  if (Node.isIdentifier(target)) {
    const decl = references(target)[0]
    if (decl) frame.env.set(decl, value)
    else walk.report(target, 'Assignment to an unresolved binding may escape a Prisma effect', frame)
    return [settle(frame, value)]
  }
  if (!Node.isPropertyAccessExpression(target) && !Node.isElementAccessExpression(target)) {
    walk.report(target, 'Unresolved assignment target', frame)
    return [settle(frame, value)]
  }
  return walk.eval(target.getExpression(), frame).flatMap(path => {
    if (path.kind !== 'next') return [path]
    const receiver = path.value
    const keyNode = Node.isElementAccessExpression(target) ? target.getArgumentExpression() : undefined
    const keys = keyNode ? walk.eval(keyNode, path) : [settle(path, empty)]
    return keys.flatMap(candidate => {
      if (candidate.kind !== 'next') return [candidate]
      const key = accessedKey(target) ?? (candidate.value.kind === 'primitive' && candidate.value.value != null ? String(candidate.value.value) : undefined)
      if (receiver.kind === 'object' && key !== undefined) {
        const setter = receiver.setters?.get(key)
        if (setter) return walk.invoke(setter, [value], target, candidate, false, receiver).map(result => result.kind === 'next' ? settle(result, value) : result)
        candidate.objects.set(receiver, new Map(properties(receiver, candidate)).set(key, value))
      } else if (receiver.kind === 'object') {
        candidate.objects.set(receiver, new Map([...properties(receiver, candidate)].map(([key]) => [key, unknown])))
        walk.report(target, 'Dynamic property assignment obscures possible effects', candidate)
      } else if (receiver.kind === 'builtin' && receiver.name === 'globalThis' && key) {
        candidate.globals.set(key, value)
      } else if (!opaque(receiver)) {
        walk.report(target, 'Unresolved property assignment may reach a client or setter', candidate)
      } else if (value.kind === 'client' || value.kind === 'delegate' || value.kind === 'operation' || value.kind === 'fn') {
        walk.report(target, 'Assignment may escape a client or function', candidate)
      }
      return [settle(candidate, value)]
    })
  })
}
