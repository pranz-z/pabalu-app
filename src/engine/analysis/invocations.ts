import { enumerationRisk } from '../../shared/index.js'
import { Node, type Node as AstNode } from 'ts-morph'
import { directive, functionNode, importSite, references, staticKey, unwrap } from '../project/syntax.js'
import { callFrame, describe, externalDetail, withDisplayFrame } from './teaching.js'
import type { Walker } from './walker.js'
import { joinValues } from './join.js'
import { errorBuiltins, functionScope, functionValue, parameterValue } from './bindings.js'
import { isModelQuery, prismaCall } from './queries.js'
import { postgresFactory, sqlModule } from '../project/stack.js'
import { sqlCall, sqlConstruct } from './sqlclient.js'
import { typeormCall, typeormConstruct, typeormMember } from './typeormclient.js'
import { modelClass, sequelizeCall, sequelizeConstruct, sequelizeMember } from '../sequelize/calls.js'
import { sequelizeDriver } from '../sequelize/models.js'
import { awaitQuery, queryInvoke, queryMember, runsWhenAwaited } from '../querybuilder/client.js'
import { drizzleFactory, expressionHelper } from '../drizzle/client.js'
import { drizzleCall, drizzleQueryCall, embedded, executeDrizzle, relationalQuery } from '../drizzle/queries.js'
import { postgresCall, observePostgres } from './postgres.js'
import { factoryExport } from '../project/supabase.js'
import { newClient, sendArguments, sendValue, supabaseCall, supabaseMember } from './supabase.js'
import { firestoreFunction, firestoreMember, firestoreMethod, isStore } from '../firestore/calls.js'
import { executeMongo, isMongo, modelValue, mongoConstruct, mongoFunction, mongoMember, mongoMethod, mongooseMember } from '../mongodb/calls.js'
import { decorator, fastifyInstance, isReply, makesInstance, replyDecorator } from './decorators.js'
import { alternatives, capabilities, clone, data, dataOnly, empty, external, opaque, primitive, promise, properties, settle, shape, truth, unknown, type Frame, type Value } from './values.js'

const terminators = new Set(['redirect','permanentRedirect','notFound','forbidden','unauthorized'])
const collections = new Set(['map','flatMap','filter','forEach','find','findIndex','some','every','reduce','reduceRight','sort','toSorted'])
const arrayMutators = new Set(['push','unshift','splice','fill'])
const authKeys = new Set(['auth','signIn','signOut','handlers'])

export function member(walk: Walker, receiver: Value, key: string | undefined, site: AstNode, frame: Frame, read = true): Frame[] {
  // The reply's own members (`send`, `code`) reach no data.
  if (isReply(receiver)) return replyDecorator(walk, receiver, key as string, frame) ?? [settle(frame, { kind: 'external', module: 'fastify', name: 'reply.' + key })]
  if (isStore(receiver)) return firestoreMember(walk, receiver, key, site, frame)
  if (receiver.kind === 'typeorm') {
    const found = typeormMember(walk, receiver, key as string, site, frame)
    if (found) return found
  }
  if (receiver.kind === 'sequelize') return sequelizeMember(walk, receiver, key, site, frame)
  if (isMongo(receiver)) return mongoMember(walk, receiver, key, site, frame)
  if (receiver.kind === 'qb') return queryMember(walk, receiver, key, site, frame)
  if (walk.context.mongodb && receiver.kind === 'external' && receiver.module === 'mongoose') {
    if (receiver.name === 'default' || receiver.name === '*') {
      const found = mongooseMember(walk, key, site, frame)
      if (found) return found
    }
    if (receiver.name === 'models') {
      walk.covered.add(site)
      return [settle(frame, modelValue(walk, key, site))]
    }
    if (receiver.name === 'connection') return mongoMember(walk, { kind: 'mongo-db', connection: true }, key, site, frame)
  }
  if (receiver.kind === 'drizzle-table') return [settle(frame,data)]
  if (receiver.kind === 'drizzle' && key === 'query') {
    walk.covered.add(site)
    return [settle(frame,{kind:'drizzle-relations',client:receiver})]
  }
  if (receiver.kind === 'drizzle-relations') {
    walk.covered.add(site)
    const schema = receiver.client.schema
    const resolved = schema && key ? walk.member(schema,key,site,frame) : [settle(frame,unknown)]
    return resolved.map(path => settle(path,{kind:'drizzle-relational',sqlite:receiver.client.sqlite,model:path.value.kind === 'drizzle-table' ? path.value.model : undefined}))
  }
  if (receiver.kind === 'drizzle' || receiver.kind === 'drizzle-query') {
    walk.covered.add(site)
    return [settle(frame,{kind:'method',receiver,name:key ?? '[dynamic]'})]
  }
  if (receiver.kind === 'supabase') return supabaseMember(walk, receiver.ref, key, site, frame)
  if (receiver.kind === 'client' || receiver.kind === 'delegate') {
    walk.covered.add(site)
    if (receiver.kind === 'delegate') return [settle(frame, { kind:'operation', model: receiver.model, name: key ?? '[dynamic]' })]
    if (key?.startsWith('$')) return [settle(frame, { kind:'operation', name:key, client:true })]
    return [settle(frame, { kind:'delegate', model:key })]
  }
  if (key === undefined) {
    if ((receiver.kind === 'object' || receiver.kind === 'array') && dataOnly(receiver,frame)) {
      const items = receiver.kind === 'object' ? [...properties(receiver,frame).values()] :
        [...receiver.entries,...(frame.objects.get(receiver)?.values() ?? [])]
      return [settle(frame,joinValues([...items,empty],undefined,frame))]
    }
    if (receiver.kind === 'data') return [settle(frame,data)]
    if (receiver.kind === 'object' || receiver.kind === 'array') {
      walk.report(site, 'call.unresolved', 'Dynamic dispatch may reach a local function, client, or getter', frame)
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
    case 'array': {
      const changes = frame.objects.get(receiver)
      const item = changes?.get(key) ?? receiver.entries[Number(key)] ?? (receiver.open ? receiver.entries[0] ?? unknown : empty)
      const dynamic = changes?.get('[dynamic]')
      if (/^\d+$/.test(key) || changes?.has(key)) return [settle(frame,dynamic
        ? joinValues([item,dynamic],() => walk.report(site, 'value.hidden', 'Array values may hide additional effects',frame),frame) : item)]
      if (key === 'length' && !receiver.open && !changes) return [settle(frame, primitive(receiver.entries.length))]
      break
    }
    case 'class': {
      const candidate = receiver.node.getMembers().find(item => 'isStatic' in item && item.isStatic() && 'getNameNode' in item && staticKey(item.getNameNode()) === key)
      if (candidate) {
        const fn = functionNode(candidate)
        if (fn && Node.isGetAccessorDeclaration(fn)) return walk.invoke({ ...functionValue(fn,frame), receiver }, [], site, frame, false)
        if (fn) return [settle(frame,{ ...functionValue(fn,frame), receiver })]
        return walk.resolve(candidate, {...frame,receiver}).map(path => ({...path,receiver:frame.receiver}))
      }
      const model = walk.context.sequelize && modelClass(walk, receiver.node)
      if (model) return sequelizeMember(walk, model, key, site, frame)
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
    case 'external': {
      const decorated = decorator(walk, receiver, key, frame)
      if (decorated) return decorated
      if (receiver.auth?.key === 'handlers' && /^(?:GET|POST)$/.test(key)) return [settle(frame, { ...receiver, name:key })]
      if (receiver.auth?.key === '*' && authKeys.has(key)) {
        return [settle(frame, { ...receiver, name:key, auth: { key, config: receiver.auth.config } })]
      }
      if (receiver.module && (receiver.name === '*' || (receiver.module === 'pg' && receiver.name === 'default') ||
      (walk.context.sql && receiver.name === 'default' && receiver.module !== 'better-sqlite3' && sqlModule(receiver.module)))) return [settle(frame, { ...receiver, name:key })]
      // `admin.firestore()` reads the same through the default import as through a namespace import.
      if (walk.context.firestore && receiver.module === 'firebase-admin' && receiver.name === 'default') return [settle(frame, { ...receiver, name:key })]
      break
    }
  }
  return [settle(frame, { kind:'method', receiver, name:key })]
}

export function invoke(walk: Walker, target: Value, args: Value[], site: AstNode, frame: Frame, observe: boolean, receiver?: Value, construct = false): Frame[] {
  if (!isModelQuery(walk,target)) walk.otherInvocations.add(site)
  if ((walk.context.drizzle || walk.context.mongodb || walk.context.querybuilder) && target.kind === 'method' && target.name === 'all' && target.receiver.kind === 'builtin' && target.receiver.name === 'Promise') {
    const list = args[0]
    const isBuilder = (item: Value) => item.kind === 'drizzle-query' || item.kind === 'mongo-query' || runsWhenAwaited(item)
    if (list?.kind === 'array' && !list.open && !frame.objects.has(list) && list.entries.some(item => alternatives(item).some(isBuilder))) {
      let paths = [frame]
      for (const item of list.entries) if (alternatives(item).some(isBuilder)) {
        paths = paths.flatMap(path => path.kind === 'next' ? walk.dispatch(site,item,path,(value,branch) =>
          value.kind === 'drizzle-query' ? executeDrizzle(walk,value,branch) : value.kind === 'mongo-query' ? executeMongo(walk,value,branch) : runsWhenAwaited(value) ? awaitQuery(walk,value,branch) : [branch]) : [path])
      }
      const rest: Value = {kind:'array',entries:list.entries.map(item =>
        joinValues(alternatives(item).map(value => isBuilder(value) ? data : value),undefined,frame))}
      return paths.flatMap(path => path.kind === 'next' ? invoke(walk,target,[rest],site,path,observe) : [settle({...path,kind:'next'},promise(path,path.value,true))])
    }
  }
  if (target.kind === 'external' && target.module === 'drizzle-orm' && target.name === 'sql') {
    walk.covered.add(site)
    walk.rawSqlCovered.add(site)
    walk.reportData(site,'drizzle.raw-sql',"Pabalu doesn't follow Drizzle raw SQL",frame)
    return [settle(frame,{kind:'drizzle-sql'})]
  }
  if (target.kind === 'external' && expressionHelper(target.module,target.name)) {
    const queries = args.flatMap(arg => embedded(arg,frame))
    walk.covered.add(site)
    return [settle(frame,queries.length ? {kind:'drizzle-expression',queries} : data)]
  }
  if (walk.context.drizzle && !construct && target.kind === 'external' && drizzleFactory(target.module,target.name)) {
    walk.covered.add(site)
    const options = args.find(value => shape(value,frame)?.has('schema'))
    return [settle(frame,{kind:'drizzle',sqlite:/\/(?:libsql(?:\/.*)?|d1|.*sqlite.*)$/.test(target.module!),schema:options && shape(options,frame)?.get('schema')})]
  }
  if (walk.context.mongodb) {
    const built = construct ? mongoConstruct(walk, target, site, frame) : undefined
    if (built) return built
    const found = mongoFunction(walk, target, args, site, frame, construct)
    if (found) return found
  }
  if (walk.context.firestore) {
    const found = firestoreFunction(walk, target, args, site, frame, construct, observe)
    if (found) return found
  }
  if (target.kind === 'supabase') return supabaseCall(walk, target.ref, args, site, frame, observe)
  if (target.kind === 'external' && factoryExport(target.module, target.name)) return newClient(walk, args, site, frame)
  if (walk.context.postgres && target.kind === 'external') {
    const factory = postgresFactory(target.module, target.name, construct)
    if (factory) {
      walk.covered.add(site)
      if (args.some(arg => capabilities(arg, frame))) walk.reportData(site, 'client.escapes', 'PostgreSQL client options may use another data capability', frame)
      return [settle(frame, { kind:'postgres', mode:factory === 'Pool' ? 'pool' : factory === 'Client' ? 'client' : 'http' })]
    }
  }
  if (walk.context.typeorm && target.kind === 'external') {
    const found = typeormConstruct(walk, target, args, site, frame, construct)
    if (found) return found
  }
  if (walk.context.sequelize) {
    if (Node.isCallExpression(site) && site.getExpression().getText() === 'require' && sequelizeDriver(site)) {
      walk.covered.add(site)
      return [settle(frame, external)]
    }
    const found = sequelizeConstruct(walk, target, args, site, frame, construct)
    if (found) return found
    const defined = walk.context.sequelize.defines.get(site)
    if (defined) {
      walk.covered.add(site)
      return [settle(frame, { kind: 'sequelize', role: 'model', model: defined })]
    }
    const model = target.kind === 'class' && construct ? modelClass(walk, target.node) : undefined
    if (model) {
      walk.covered.add(site)
      return [settle(frame, { ...model, role: 'instance', origin: 'new' })]
    }
  }
  if (walk.context.querybuilder) {
    const found = queryInvoke(walk, target, args, site, frame, observe, construct)
    if (found) return found
  }
  if (walk.context.sql && target.kind === 'external') {
    const found = sqlConstruct(walk, target, args, site, frame, construct)
    if (found) return found
  }
  if (target.kind === 'method' && target.receiver.kind === 'builtin' && target.receiver.name === 'Promise' &&
      ['all', 'allSettled', 'race', 'any', 'resolve'].includes(target.name) && walk.builtQueries.length) {
    const sent = sendArguments(walk, target.name, args, frame)
    // Nothing is left to hand over once every builder has been sent.
    if (sent.args !== args && !sent.args.some(arg => capabilities(arg, sent.frame))) {
      walk.covered.add(site)
      return [settle(sent.frame, promise(sent.frame, external))]
    }
  }
  if (target.kind === 'builtin' && target.name === 'Error.super') {
    walk.externalCalls.add(site)
    if (args.some(arg => capabilities(arg,frame))) walk.reportData(site, 'client.escapes', 'Error constructor receives a Prisma capability',frame)
    return [settle(frame,frame.receiver ?? data)]
  }
  if (target.kind === 'operation' && !['call','bind','apply'].includes(target.name)) return prismaCall(walk, target, args, site, frame, observe)
  if (target.kind === 'fn') return local(walk, target, args, site, frame, observe, receiver, construct)
  if (target.kind === 'class' && construct) return instantiate(walk, target, args, site, frame)
  if (target.kind === 'method') {
    const { receiver: base, name } = target
    if (base.kind === 'drizzle') return drizzleCall(walk,base,name,args,site,frame,observe)
    if (isStore(base)) return firestoreMethod(walk, base, name, args, site, frame, observe)
    if (isMongo(base)) return mongoMethod(walk, base, name, args, site, frame, observe)
    if (base.kind === 'drizzle-relational') return relationalQuery(walk,base,name,args,site,frame)
    if (base.kind === 'drizzle-cte-name' && name === 'as' && args[0]?.kind === 'drizzle-query' && args[0].op === 'select') {
      walk.covered.add(site)
      return [settle(frame,{kind:'drizzle-cte',query:args[0]})]
    }
    if (base.kind === 'drizzle-query') return drizzleQueryCall(walk,base,name,args,site,frame,observe)
    if (base.kind === 'map') {
      const [key, stored] = args
      const index = key?.kind === 'primitive' && typeof key.value === 'string' ? 'key:' + key.value : undefined
      const fields = frame.objects.get(base) ?? new Map<string, Value>()
      if (name === 'get' && args.length === 1 && !fields.has('unknown')) {
        const fallback = fields.get('*')
        const candidates = index === undefined ? [empty, ...fields.values()] : [fields.get(index) ?? empty, ...(fallback ? [fallback] : [])]
        walk.covered.add(site)
        return [settle(frame, joinValues(candidates, () => walk.report(site, 'value.hidden', 'Map keys may hide additional effects', frame), frame))]
      }
      if (name === 'set' && args.length === 2 && alternatives(stored).every(item => item.kind === 'postgres')) {
        const slot = index ?? '*'
        const previous = fields.get(slot)
        const value = index === undefined && previous ? joinValues([previous, stored],
          () => walk.report(site, 'value.hidden', 'Map keys may hide additional effects', frame), frame) : stored
        frame.objects.set(base, new Map(fields).set(slot, value))
        walk.covered.add(site)
        return [settle(frame, base)]
      }
      frame.objects.set(base, new Map(fields).set('unknown', unknown))
    }
    if (base.kind === 'postgres') return postgresCall(walk, base, name, args, site, frame)
    if (base.kind === 'typeorm') return typeormCall(walk, base, name, args, site, frame, observe)
    if (base.kind === 'sequelize') return sequelizeCall(walk, base, name, args, site, frame, observe)
    if (base.kind === 'sql') return sqlCall(walk, base, name, args, site, frame, observe)
    if (base.kind === 'postgres-query' && ['then', 'catch', 'finally'].includes(name)) {
      return observePostgres(walk, base, frame).flatMap(path =>
        invoke(walk, { kind:'method', name, receiver:promise(path, path.kind === 'throw' ? path.value : external, path.kind === 'throw') },
          args, site, { ...path, kind:'next' }, observe))
    }
    if ((base.kind === 'fn' || base.kind === 'operation' || base.kind === 'external') && ['call','apply','bind'].includes(name)) {
      if (name === 'bind' && base.kind === 'fn') return [settle(frame, { ...base, receiver:args[0], bound:[...(base.bound ?? []), ...args.slice(1)] })]
      if (name === 'call') return walk.invoke(base, args.slice(1), site, frame, observe, args[0])
      if (name === 'apply' && (args[1]?.kind === 'array' && !args[1].open || !args[1])) {
        return walk.invoke(base, args[1]?.kind === 'array' ? args[1].entries : [], site, frame, observe, args[0])
      }
    }
    if (base.kind === 'array' && arrayMutators.has(name)) {
      const items = name === 'splice' ? args.slice(2) : name === 'fill' ? args.slice(0,1) : args
      if (items.length) {
        const fields = new Map(frame.objects.get(base))
        fields.set('[dynamic]',joinValues([fields.get('[dynamic]') ?? empty,...items],() =>
          walk.report(site, 'value.hidden', 'Array mutation may hide additional effects',frame),frame))
        frame.objects.set(base,fields)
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
  // A tRPC middleware's `next({ ctx })` adds to what the procedures after it get as `ctx`.
  if (target.kind === 'external' && target.module === 'trpc' && target.request?.kind === 'object' && args[0]?.kind === 'object') {
    const added = args[0].props.get('ctx'), before = target.request.props.get('ctx')
    if (added?.kind === 'object' && before?.kind === 'object') {
      target.request.props.set('ctx', { kind: 'object', props: new Map([...before.props, ...added.props]), open: before.open || added.open })
      return [settle(frame, unknown)]
    }
  }
  if (target.kind === 'external' && target.module === 'react' && target.name === 'cache' &&
    args.length === 1 && alternatives(args[0]).every(value => value.kind === 'fn')) {
    // Cache hits may skip the loader. Follow its effects at the call site for a possible cache miss.
    walk.covered.add(site)
    return [settle(frame, args[0])]
  }
  if (target.kind === 'external' && target.module === 'next/navigation' && terminators.has(target.name ?? '')) {
    const targetArgument = args[0]
    const destination = targetArgument?.kind === 'primitive' && typeof targetArgument.value === 'string' ? targetArgument.value : undefined
    return [walk.terminate(site,frame,target.name!,destination)]
  }
  if (target.kind === 'external' && target.module === 'next-auth' && ['default','NextAuth'].includes(target.name ?? '')) {
    return [settle(frame, { kind:'external', module:'next-auth', auth:{ key:'*', config:args[0] ?? unknown } })]
  }
  if (target.kind === 'external' && target.auth) return auth(walk, target.auth, args, site, frame)
  if (construct && target.kind === 'external' && target.module === '@prisma/client' && target.name === 'PrismaClient') return [settle(frame, { kind:'client' })]
  if (walk.context.postgres && construct && target.kind === 'builtin' && target.name === 'Map' && !args.length) {
    walk.covered.add(site)
    return [settle(frame, { kind:'map' })]
  }
  if (construct && target.kind === 'builtin' && target.name === 'Promise') {
    const executor = args[0]
    if (!executor || !alternatives(executor).every(item => item.kind === 'fn')) {
      walk.report(site, 'call.unresolved', 'Unresolved Promise executor', frame)
      return [settle(frame, promise(frame,unknown))]
    }
    return walk.invoke(executor, [external, external], site, frame, false).map(path => ({
      ...path, kind:'next', label:undefined, value:promise(path,external,path.kind === 'throw' || path.kind === 'terminate',path.label),
    }))
  }
  if (walk.context.drizzle && args.some(arg => embedded(arg,frame).length)) walk.reportData(site, 'query.sent', 'Drizzle query may run elsewhere',frame)
  if (target.kind === 'external' || target.kind === 'builtin' || (target.kind === 'method' && externalReceiver(target.receiver))) {
    return externalCall(walk, target, args, site, frame)
  }
  walk.report(site, 'call.unresolved', 'Unresolved invocation may reach a Prisma effect', frame)
  return [settle(frame, unknown)]
}

function externalReceiver(receiver: Value): boolean {
  switch (receiver.kind) {
    case 'data':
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
    walk.report(site, 'call.unresolved', 'Unavailable or recursive local call may reach additional effects', frame)
    return [settle(frame, unknown)]
  }
  walk.covered.add(site)
  if (walk.nextEntry && directive(node.getSourceFile(), 'use client')) {
    walk.report(site, 'call.client-boundary', 'A server render calls a function across a client component boundary', frame)
    return [settle(frame, unknown)]
  }
  if (walk.nextEntry) walk.renderRoots.add(node)
  const instance: Value | undefined = construct ? { kind:'object', props:new Map() } : undefined
  const parent = node.getParent()
  const name = ('getName' in node ? node.getName() : undefined) ??
    (Node.isVariableDeclaration(parent) || Node.isPropertyAssignment(parent) ? parent.getName() : undefined)
  const display = frame.stack.length && name ? callFrame(site, node, name, frame) : undefined
  const start = withDisplayFrame(frame, display, displayFrames =>
    clone(frame, { receiver: instance ?? receiver ?? target.receiver, stack:[...frame.stack,site], displayFrames }))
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
    const result = paths.flatMap(path => path.kind !== 'next' ? [path] : Node.isBlock(body) ? (frame.stack.length === 0 && !walk.middleware ? walk.sequence(body.getStatements(),[path],true) : walk.exec(body, path)) :
      walk.eval(body, path).map(end => end.kind === 'next' ? { ...end, kind:'return' as const } : end))
    // An async function sends the builder it returns.
    const settled = async && walk.builtQueries.length
      ? result.flatMap(path => path.kind === 'return' || path.kind === 'next'
        ? sendValue(walk, path).map(sent => sent.kind === 'next' || sent.kind === 'return' ? { ...sent, kind: path.kind } : sent) : [path])
      : result
    return settled.map(path => {
      for (const decl of restore) {
        const previous = frame.env.get(decl)
        if (previous) path.env.set(decl, previous)
        else path.env.delete(decl)
      }
      const out = { ...path, receiver: frame.receiver, stack:frame.stack, displayFrames:frame.displayFrames }
      if ((path.kind === 'throw' || path.kind === 'terminate') && async && !observe) {
        return { ...out, kind:'next', label:undefined, value:promise(path,path.value,true,path.label) }
      }
      if (path.kind !== 'return' && path.kind !== 'next') return out
      const value = instance && (path.kind !== 'return' || path.value.kind === 'primitive') ? instance : path.kind === 'return' ? path.value : empty
      return { ...out, kind:'next', value: async ? joinValues(alternatives(value).map(item => item.kind === 'promise' ? item : promise(path,item)),
        () => walk.report(site, 'value.hidden', 'Promise alternatives may hide additional effects',path)) : value }
    })
  } finally {
    walk.active.delete(node)
  }
}

export function hasBuiltinErrorBase(node: Extract<Value,{kind:'class'}>['node']) {
  const heritage = node.getExtends()
  if (!heritage) return false
  const base = unwrap(heritage.getExpression())
  return Node.isIdentifier(base) && errorBuiltins.has(base.getText()) && !importSite(base) &&
    !references(base).some(decl => decl.getSourceFile().getFilePath().startsWith('/project/'))
}

function instantiate(walk: Walker, target: Extract<Value,{ kind:'class' }>, args: Value[], site: AstNode, frame: Frame) {
  const node = target.node
  const props = new Map<string,Value>()
  const setters = new Map<string,Value>()
  const inherited = !!node.getExtends() && !hasBuiltinErrorBase(node)
  const instance: Value = { kind:'object', props, setters, open:inherited }
  if (inherited) walk.report(site, 'code.unsupported', 'Class inheritance may reach additional constructors or members', frame)
  for (const item of node.getMembers()) {
    if (!('getNameNode' in item) || ('isStatic' in item && item.isStatic())) continue
    const name = staticKey(item.getNameNode())
    const fn = functionNode(item)
    if (name && fn) (Node.isSetAccessorDeclaration(fn) ? setters : props).set(name, { ...functionValue(fn,frame), receiver:instance })
  }
  let paths = [clone(frame, { receiver: instance })]
  for (const item of node.getProperties().filter(item => !item.isStatic())) {
    const name = staticKey(item.getNameNode()), init = item.getInitializer()
    if (!name) { walk.report(item, 'code.unsupported', 'Dynamic class field may reach a Prisma effect', frame); continue }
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
  const changes = frame.objects.get(base)
  const items = base.kind === 'array' ? [...base.entries,...(changes?.values() ?? [])] : []
  const exact = base.kind === 'array' && !base.open && !changes
  if (exact && (items.length === 0 || (name.startsWith('reduce') && items.length === 1 && args.length === 1) || (['sort','toSorted'].includes(name) && items.length < 2))) {
    return [settle(frame, external)]
  }
  const item = items.length ? joinValues(items,() => walk.report(site, 'value.hidden', 'Collection values may hide additional effects',frame)) : unknown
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
  if (risk) {
    const enumeration = target.kind === 'method' && target.receiver.kind === 'builtin' &&
      target.receiver.name === 'Object' && target.name === 'entries'
    walk.reportData(site, 'call.passed-client', enumeration ? enumerationRisk : 'External call may reach Prisma effects through a passed or retained client', frame)
  }
  const call = describe(() => externalDetail(site, target, args, risk))
  walk.flow.step(site, 'external', site.getText().slice(0,180), frame, { call })
  const value = risk ? { kind:'external' as const, risk:true } : makesInstance(target) ? fastifyInstance : dataResult(target,site)
  return [
    settle(frame,value),
    ...(frame.capture ? [walk.stop(site,clone(frame),'Call may throw',call)] : []),
  ]
}

function dataResult(target: Value, site: AstNode): Value {
  if (target.kind === 'builtin') {
    switch (target.name) {
      case 'String': return { kind:'data',family:'string' }
      case 'Number': return { kind:'data',family:'number' }
      case 'Boolean': return { kind:'data',family:'boolean' }
      case 'Date': return { kind:'data',family:'date' }
      case 'RegExp': return { kind:'data',family:'regexp' }
    }
    if (errorBuiltins.has(target.name)) return data
  }
  if (target.kind === 'method') {
    const { receiver, name } = target
    const callee = Node.isCallExpression(site) ? unwrap(site.getExpression()) : undefined
    const base = callee && (Node.isPropertyAccessExpression(callee) || Node.isElementAccessExpression(callee))
      ? callee.getExpression() : undefined
    const type = base && base.getType()
    const string = (receiver.kind === 'data' && receiver.family === 'string') ||
      (receiver.kind === 'primitive' && typeof receiver.value === 'string') ||
      (type && (type.isString() || type.isStringLiteral()))
    if (string && name === 'split') return { kind:'array',entries:[{kind:'data',family:'string'}],open:true }
    if (string && /^(?:trim(?:Start|End)?|to(?:Upper|Lower|LocaleUpper|LocaleLower)Case|slice|substring|substr|replace(?:All)?|concat|repeat|pad(?:Start|End)|normalize)$/.test(name)) {
      return { kind:'data',family:'string' }
    }
    if (receiver.kind === 'data' || receiver.kind === 'primitive') return data
  }
  return external
}

function auth(walk: Walker, boundary: NonNullable<Extract<Value,{kind:'external'}>['auth']>, args: Value[], site: AstNode, frame: Frame): Frame[] {
  if (args.some(arg => capabilities(arg,frame))) walk.reportData(site, 'client.escapes', 'NextAuth call receives a Prisma client',frame)
  if (boundary.key === 'auth') walk.flow.sessions.reads.set(site,'session')
  const display = callFrame(site, site, boundary.key, frame, 'auth')
  walk.flow.step(site,'external','NextAuth.' + boundary.key,frame, { call: { module: 'next-auth', name: boundary.key, boundaryKey: display.key } })
  const config = shape(boundary.config,frame)
  if (!config) {
    walk.report(site, 'auth.nextauth', 'Unresolved NextAuth callbacks or events',frame)
    return [settle(frame,external)]
  }
  let paths = [frame]
  for (const key of ['callbacks','events']) {
    const section = config.get(key)
    if (!section) continue
    const fields = shape(section,frame)
    if (!fields) { walk.report(site, 'auth.nextauth', 'Unresolved NextAuth ' + key,frame); continue }
    for (const [name, fn] of fields) {
      // Reading the session fires only the session event. Sign-in, sign-out and account events need a sign-in flow.
      if (key === 'events' && boundary.key === 'auth' && name !== 'session') continue
      paths = walk.merge(site, paths.flatMap(path => path.kind !== 'next' ? [path] : [path, ...withDisplayFrame(path, display, displayFrames => walk.invoke(fn, [], site, clone(path, { displayFrames }), true)
        .map(result => ({ ...result, displayFrames: path.displayFrames })))]))
    }
  }
  return paths.map(path => path.kind === 'next' ? settle(path,external) : path)
}
