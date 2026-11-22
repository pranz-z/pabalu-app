import { Node, type Node as AstNode } from 'ts-morph'
import { functionNode, references, staticKey } from '../project/syntax.js'
import type { Walker } from './walker.js'
import { joinValues } from './join.js'
import { functionScope, functionValue, parameterValue } from './bindings.js'
import { prismaCall } from './queries.js'
import { alternatives, capabilities, clone, empty, external, opaque, primitive, promise, properties, settle, shape, truth, unknown, type Frame, type Value } from './values.js'

const terminators = new Set(['redirect','permanentRedirect','notFound','forbidden','unauthorized'])
const collections = new Set(['map','flatMap','filter','forEach','find','findIndex','some','every','reduce','reduceRight','sort','toSorted'])
const authKeys = new Set(['auth','signIn','signOut','handlers'])

export function member(walk: Walker, receiver: Value, key: string | undefined, site: AstNode, frame: Frame, read = true): Frame[] {
  if (receiver.kind === 'client' || receiver.kind === 'delegate') {
    walk.covered.add(site)
    if (receiver.kind === 'delegate') return [settle(frame, { kind:'operation', model: receiver.model, name: key ?? '[dynamic]' })]
    if (key?.startsWith('$')) return [settle(frame, { kind:'operation', name:key, client:true })]
    return [settle(frame, { kind:'delegate', model:key })]
  }
  if (key === undefined) {
    if (receiver.kind === 'object' || receiver.kind === 'array') {
      walk.report(site, 'Dynamic dispatch may reach a local function, client, or getter', frame)
      return [settle(frame, unknown)]
    }
    return [settle(frame, { kind:'method', receiver, name:'[dynamic]' })]
  }
  switch (receiver.kind) {
    case 'object': {
      const item = properties(receiver, frame).get(key)
      if (item) return walk.dispatch(site,item,frame,(value,path) => {
        if (value.kind !== 'fn') return [settle(path,value)]
        const bound = { ...value, receiver }
        return read && Node.isGetAccessorDeclaration(value.node)
          ? walk.invoke(bound,[],site,path,false) : [settle(path,bound)]
      })
      return [settle(frame, receiver.open ? unknown : key === 'toString' ? { kind:'method', receiver, name:key } : empty)]
    }
    case 'array':
      if (/^\d+$/.test(key)) return [settle(frame, receiver.entries[Number(key)] ?? (receiver.open ? unknown : empty))]
      if (key === 'length' && !receiver.open) return [settle(frame, primitive(receiver.entries.length))]
      break
    case 'class': {
      const candidate = receiver.node.getMembers().find(item => 'isStatic' in item && item.isStatic() && 'getNameNode' in item && staticKey(item.getNameNode()) === key)
      if (candidate) {
        const fn = functionNode(candidate)
        if (fn && Node.isGetAccessorDeclaration(fn)) return walk.invoke({ ...functionValue(fn,frame), receiver }, [], site, frame, false)
        if (fn) return [settle(frame,{ ...functionValue(fn,frame), receiver })]
        return walk.resolve(candidate, {...frame,receiver}).map(path => ({...path,receiver:frame.receiver}))
      }
      break
    }
    case 'namespace': {
      const section = receiver.node.getExportedDeclarations().get(key)
      if (section?.length) return walk.resolve(section.find(decl => functionNode(decl)?.getBody()) ?? section[0], frame)
      return [settle(frame, unknown)]
    }
    case 'builtin':
      if (receiver.name === 'globalThis') {
        const cached = frame.globals.get(key)
        if (cached) return [settle(frame, cached)]
        const expressions = walk.context.globals.get(key)?.filter(expression =>
          ![expression, ...expression.getDescendants()].some(node => Node.isIdentifier(node) &&
            references(node).some(declaration => walk.active.has(declaration))))
        if (expressions?.length && !walk.active.has(expressions[0])) {
          walk.active.add(expressions[0])
          try {
            return expressions.flatMap(expression => walk.eval(expression, clone(frame))).map(path => {
              if (path.kind === 'next') path.globals.set(key, path.value)
              return path
            })
          } finally {
            walk.active.delete(expressions[0])
          }
        }
        return [settle(frame, { kind:'cache', name:key })]
      }
      break
    case 'external':
      if (receiver.auth?.key === 'handlers' && /^(?:GET|POST)$/.test(key)) return [settle(frame, { ...receiver, name:key })]
      if (receiver.auth?.key === '*' && authKeys.has(key)) {
        return [settle(frame, { ...receiver, name:key, auth: { key, config: receiver.auth.config } })]
      }
      if (receiver.module && receiver.name === '*') return [settle(frame, { ...receiver, name:key })]
      break
  }
  return [settle(frame, { kind:'method', receiver, name:key })]
}

export function invoke(walk: Walker, target: Value, args: Value[], site: AstNode, frame: Frame, observe: boolean, receiver?: Value, construct = false): Frame[] {
  if (target.kind === 'operation' && !['call','bind','apply'].includes(target.name)) return prismaCall(walk, target, args, site, frame, observe)
  if (target.kind === 'fn') return local(walk, target, args, site, frame, observe, receiver, construct)
  if (target.kind === 'class' && construct) return instantiate(walk, target, args, site, frame)
  if (target.kind === 'method') {
    const { receiver: base, name } = target
    if ((base.kind === 'fn' || base.kind === 'operation' || base.kind === 'external') && ['call','apply','bind'].includes(name)) {
      if (name === 'bind' && base.kind === 'fn') return [settle(frame, { ...base, receiver:args[0], bound:[...(base.bound ?? []), ...args.slice(1)] })]
      if (name === 'call') return walk.invoke(base, args.slice(1), site, frame, observe, args[0])
      if (name === 'apply' && (args[1]?.kind === 'array' && !args[1].open || !args[1])) {
        return walk.invoke(base, args[1]?.kind === 'array' ? args[1].entries : [], site, frame, observe, args[0])
      }
    }
    if (collections.has(name) && (base.kind === 'array' || (base.kind === 'typed' && (base.type ?? base.node.getType()).isArray()))) {
      return collection(walk, base, name, args, site, frame)
    }
    if (base.kind === 'promise' && ['then','catch','finally'].includes(name)) {
      const callback = args[base.rejected && name === 'then' ? 1 : 0]
      if (callback && (name === 'finally' || ((name === 'catch' && !!base.rejected) || (name === 'then' && (!base.rejected || args[1] !== undefined))))) {
        const start = clone(frame,{writes:new Set([...frame.writes,...base.writes])})
        return walk.invoke(callback,[base.value],site,start,true).map(path => {
          if (path.kind === 'throw' || path.kind === 'terminate') {
            return { ...path, kind:'next', label:undefined, value:promise(path,path.value,true,path.label) }
          }
          if (path.kind !== 'next') return path
          return settle(path,name === 'finally' ? promise(path,base.value,base.rejected,base.terminator) : promise(path,path.value))
        })
      }
      return [settle(frame, base)]
    }
  }
  if (target.kind === 'external' && target.module === 'next/navigation' && terminators.has(target.name ?? '')) {
    return [walk.terminate(site,frame,target.name!)]
  }
  if (target.kind === 'external' && target.module === 'next-auth' && ['default','NextAuth'].includes(target.name ?? '')) {
    return [settle(frame, { kind:'external', module:'next-auth', auth:{ key:'*', config:args[0] ?? unknown } })]
  }
  if (target.kind === 'external' && target.auth) return auth(walk, target.auth, args, site, frame)
  if (construct && target.kind === 'external' && target.module === '@prisma/client' && target.name === 'PrismaClient') return [settle(frame, { kind:'client' })]
  if (construct && target.kind === 'builtin' && target.name === 'Promise') {
    const executor = args[0]
    if (!executor || !alternatives(executor).every(item => item.kind === 'fn')) {
      walk.report(site, 'Unresolved Promise executor', frame)
      return [settle(frame, promise(frame,unknown))]
    }
    return walk.invoke(executor, [external, external], site, frame, false).map(path => ({
      ...path, kind:'next', label:undefined, value:promise(path,external,path.kind === 'throw' || path.kind === 'terminate',path.label),
    }))
  }
  if (target.kind === 'external' || target.kind === 'builtin' || (target.kind === 'method' && externalReceiver(target.receiver))) {
    return externalCall(walk, target, args, site, frame)
  }
  walk.report(site, 'Unresolved invocation may reach a Prisma effect', frame)
  return [settle(frame, unknown)]
}

function externalReceiver(receiver: Value): boolean {
  switch (receiver.kind) {
    case 'external':
    case 'builtin':
    case 'primitive':
    case 'typed':
    case 'array':
    case 'object':
      return true
    case 'method':
      return externalReceiver(receiver.receiver)
    default:
      return false
  }
}

function local(walk: Walker, target: Extract<Value,{ kind:'fn' }>, args: Value[], site: AstNode, frame: Frame, observe: boolean, receiver?: Value, construct = false): Frame[] {
  const { node } = target
  const body = node.getBody()
  if (!body || walk.active.has(node) || walk.active.size >= 45) {
    walk.report(site, 'Unavailable or recursive local call may reach additional effects', frame)
    return [settle(frame, unknown)]
  }
  walk.covered.add(site)
  const instance: Value | undefined = construct ? { kind:'object', props:new Map() } : undefined
  const start = clone(frame, { receiver: instance ?? receiver ?? target.receiver, stack:[...frame.stack,site] })
  const scoped = functionScope(node)
  const restore = new Set(scoped)
  for (const [decl,value] of target.closure ?? []) {
    if (start.env.has(decl)) continue
    start.env.set(decl,value)
    restore.add(decl)
  }
  for (const decl of scoped) start.env.delete(decl)
  const parameters = [...(target.bound ?? []), ...args]
  walk.active.add(node)
  try {
    let paths = [start]
    for (const [i,parameter] of node.getParameters().entries()) {
      const passed = parameter.isRestParameter() ? {kind:'array' as const, entries:parameters.slice(i)} : parameters[i]
      paths = walk.merge(parameter,paths.flatMap(path => {
        if (path.kind !== 'next') return [path]
        return walk.dispatch(parameter,passed ?? empty,path,(item,start) => {
          const fallback = parameter.getInitializer()
          const missing = item.kind === 'primitive' && item.value === undefined
          const initial = fallback && missing ? walk.eval(fallback,start) :
            [settle(start, (!passed || item.kind === 'unknown') ? parameterValue(walk,parameter) : item)]
          return initial.flatMap(candidate => {
            if (candidate.kind !== 'next') return [candidate]
            const self = candidate.receiver
            if (Node.isConstructorDeclaration(node) && parameter.isParameterProperty() && self?.kind === 'object') {
              candidate.objects.set(self, new Map(properties(self,candidate)).set(parameter.getName(),candidate.value))
            }
            return walk.bind(parameter,parameter.getNameNode(),candidate.value,candidate)
          })
        })
      }))
    }
    const async = 'isAsync' in node && node.isAsync()
    const result = paths.flatMap(path => path.kind !== 'next' ? [path] : Node.isBlock(body) ? (frame.stack.length === 0 ? walk.sequence(body.getStatements(),[path],true) : walk.exec(body, path)) :
      walk.eval(body, path).map(end => end.kind === 'next' ? { ...end, kind:'return' as const } : end))
    return result.map(path => {
      for (const decl of restore) {
        const previous = frame.env.get(decl)
        if (previous) path.env.set(decl, previous)
        else path.env.delete(decl)
      }
      const out = { ...path, receiver: frame.receiver, stack:frame.stack }
      if ((path.kind === 'throw' || path.kind === 'terminate') && async && !observe) {
        return { ...out, kind:'next', label:undefined, value:promise(path,path.value,true,path.label) }
      }
      if (path.kind !== 'return' && path.kind !== 'next') return out
      const value = instance && (path.kind !== 'return' || path.value.kind === 'primitive') ? instance : path.kind === 'return' ? path.value : empty
      return { ...out, kind:'next', value: async ? joinValues(alternatives(value).map(item => item.kind === 'promise' ? item : promise(path,item)),
        () => walk.report(site,'Promise alternatives may hide additional effects',path)) : value }
    })
  } finally {
    walk.active.delete(node)
  }
}

function instantiate(walk: Walker, target: Extract<Value,{ kind:'class' }>, args: Value[], site: AstNode, frame: Frame) {
  const node = target.node
  const props = new Map<string,Value>()
  const setters = new Map<string,Value>()
  const instance: Value = { kind:'object', props, setters, open:!!node.getExtends() }
  if (node.getExtends()) walk.report(site, 'Class inheritance may reach additional constructors or members', frame)
  for (const item of node.getMembers()) {
    if (!('getNameNode' in item) || ('isStatic' in item && item.isStatic())) continue
    const name = staticKey(item.getNameNode())
    const fn = functionNode(item)
    if (name && fn) (Node.isSetAccessorDeclaration(fn) ? setters : props).set(name, { ...functionValue(fn,frame), receiver:instance })
  }
  let paths = [clone(frame, { receiver: instance })]
  for (const item of node.getProperties().filter(item => !item.isStatic())) {
    const name = staticKey(item.getNameNode()), init = item.getInitializer()
    if (!name) { walk.report(item, 'Dynamic class field may reach a Prisma effect', frame); continue }
    paths = walk.merge(item,paths.flatMap(path => {
      if (path.kind !== 'next') return [path]
      const values = init ? walk.eval(init, path) : [settle(path, empty)]
      return values.map(next => {
        if (next.kind === 'next') next.objects.set(instance, new Map(properties(instance, next)).set(name, next.value))
        return next
      })
    }))
  }
  const ctor = node.getConstructors().find(item => !!item.getBody())
  return paths.flatMap(path => {
    if (path.kind !== 'next') return [path]
    if (!ctor) return [settle({ ...path, receiver:frame.receiver }, instance)]
    return walk.invoke(functionValue(ctor,frame),args,site,path,false,instance).map(end =>
      end.kind === 'next' ? settle({...end,receiver:frame.receiver}, end.value.kind === 'object' ? end.value : instance) : end)
  })
}

function collection(walk: Walker, base: Value, name: string, args: Value[], site: AstNode, frame: Frame): Frame[] {
  walk.flow.step(site,'external','Array.' + name,frame)
  const callback = args[0]
  if (!callback) return [settle(frame, external)]
  const items = base.kind === 'array' ? base.entries : []
  const exact = base.kind === 'array' && !base.open
  if (exact && (items.length === 0 || (name.startsWith('reduce') && items.length === 1 && args.length === 1) || (['sort','toSorted'].includes(name) && items.length < 2))) {
    return [settle(frame, external)]
  }
  const item = items.length ? joinValues(items,() => walk.report(site,'Collection values may hide additional effects',frame)) : unknown
  const index = exact && items.length === 1 ? primitive(0) : unknown
  const input = name.startsWith('reduce') || ['sort','toSorted'].includes(name) ? [unknown,item] : [item,index,base]
  const results = walk.invoke(callback, input, site, clone(frame, { edge:'item' }), false)
  const runnable = results.map(path => path.kind !== 'next' ? path : settle(path, name === 'map' ? {kind:'array',entries:[path.value],open:true} : external))
  return [...(exact && !['sort','toSorted'].includes(name) ? [] : [settle(clone(frame, {edge:'empty'}),external)]), ...runnable]
}

function externalCall(walk: Walker, target: Value, args: Value[], site: AstNode, frame: Frame): Frame[] {
  walk.externalCalls.add(site)
  // A package participates in app database effects only through capabilities the app hands it.
  // The independent reference sweep checks callback bodies originating in those arguments.
  const risk = args.some(arg => capabilities(arg, frame)) || capabilities(target, frame)
  if (risk) walk.report(site, 'External call may reach Prisma effects through a passed or retained client', frame)
  walk.flow.step(site, 'external', site.getText().slice(0,180), frame)
  const value: Value = { kind:'external', ...(risk && {risk:true}) }
  return [
    settle(frame,value),
    ...(frame.capture ? [walk.stop(site,clone(frame),'Call may throw')] : []),
  ]
}

function auth(walk: Walker, boundary: NonNullable<Extract<Value,{kind:'external'}>['auth']>, args: Value[], site: AstNode, frame: Frame): Frame[] {
  if (args.some(arg => capabilities(arg,frame))) walk.report(site,'NextAuth call receives a Prisma client',frame)
  walk.flow.step(site,'external','NextAuth.' + boundary.key,frame)
  const config = shape(boundary.config,frame)
  if (!config) {
    walk.report(site,'Unresolved NextAuth callbacks or events',frame)
    return [settle(frame,external)]
  }
  let paths = [frame]
  for (const key of ['callbacks','events']) {
    const section = config.get(key)
    if (!section) continue
    const fields = shape(section,frame)
    if (!fields) { walk.report(site,'Unresolved NextAuth ' + key,frame); continue }
    for (const fn of fields.values()) {
      paths = walk.merge(site, paths.flatMap(path => path.kind !== 'next' ? [path] : [path, ...walk.invoke(fn, [],site,clone(path),true)]))
    }
  }
  return paths.map(path => path.kind === 'next' ? settle(path,external) : path)
}
