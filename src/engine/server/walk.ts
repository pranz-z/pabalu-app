import { fastifyInstance, fastifyReply } from '../analysis/decorators.js'
import { Node, type ClassDeclaration, type ParameterDeclaration } from 'ts-morph'
import type { Entry } from '../entries/index.js'
import type { Walker } from '../analysis/walker.js'
import { clone, data, hasPendingEdge, settle, unknown, type Frame, type Value } from '../analysis/values.js'
import { definition, importSite, unwrap } from '../project/syntax.js'
import { dataFreeModule } from '../sweep/foreign.js'
import { entityOf } from '../analysis/typeormclient.js'
import type { ServerRoute } from './routes.js'

/** Gives what calls on it run: nothing Pabalu can name, so each call is an unknown where it happens. */
const opaqueProvider = (): Value => ({ kind: 'object', props: new Map(), open: true })
const providerDepth = 6
/** Steps each middleware can count on, and the handler: heavy middleware must not hide what the route itself does. */
const middlewareSteps = 3_000
const handlerSteps = 15_000
/** Express's `next`: a request goes on to the next handler, which the chain walks anyway. */
const expressNext: Value = { kind: 'external', module: 'express', name: 'next' }
const requestData = ['body', 'params', 'query', 'headers', 'cookies', 'signedCookies', 'method', 'path', 'url', 'originalUrl', 'baseUrl', 'hostname', 'ip', 'ips', 'protocol', 'secure', 'xhr', 'fresh', 'stale', 'subdomains', 'route']
const requestMethods = ['get', 'header', 'accepts', 'acceptsCharsets', 'acceptsEncodings', 'acceptsLanguages', 'is', 'range', 'param']

/** Fastify's own request fields; `log` and the rest of the instance behind it are the framework's. */
const fastifyRequestData = ['body', 'params', 'query', 'headers', 'id', 'ip', 'ips', 'hostname', 'host', 'port', 'protocol', 'method', 'url', 'originalUrl', 'routerPath', 'routerMethod', 'cookies', 'raw']
/** What a Koa context holds from the request and the response, and the calls it makes itself. */
const koaContextData = ['params', 'query', 'querystring', 'headers', 'header', 'method', 'path', 'url', 'originalUrl', 'href', 'origin', 'host', 'hostname', 'ip', 'ips', 'protocol', 'secure', 'search', 'subdomains', 'body', 'status', 'message', 'type', 'length', 'lastModified', 'etag', 'headerSent', 'writable', 'fresh', 'stale', 'idempotent', 'socket', 'req', 'res', 'cookies']
const koaContextMethods = ['get', 'set', 'append', 'remove', 'is', 'accepts', 'acceptsCharsets', 'acceptsEncodings', 'acceptsLanguages', 'throw', 'assert', 'redirect', 'attachment', 'flushHeaders', 'inspect', 'toJSON', 'onerror']
const koaRequestData = ['body', 'files', 'query', 'querystring', 'headers', 'header', 'method', 'path', 'url', 'originalUrl', 'href', 'origin', 'host', 'hostname', 'ip', 'ips', 'protocol', 'secure', 'search', 'subdomains', 'fresh', 'stale', 'idempotent', 'length', 'type', 'charset', 'socket']

function external(module: string, name: string): Value { return { kind: 'external', module, name } }

/** The request object of a Fastify route, or the context of a Koa one. What a hook or middleware stores on it is what the handler reads. */
function framework(kind: 'fastify' | 'koa' | 'trpc', ctx?: Value): Value {
  if (kind === 'trpc') {
    // What a procedure gets: `ctx` (made by the context function when Pabalu can follow it), the parsed `input` and the call's own fields.
    const props = new Map<string, Value>(['input', 'path', 'type', 'signal', 'meta'].map(key => [key, data]))
    props.set('ctx', ctx ?? { kind: 'object', props: new Map(), open: true })
    const request: Value = { kind: 'object', props, open: true }
    props.set('next', { kind: 'external', module: 'trpc', name: 'next', request })
    props.set('getRawInput', external('trpc', 'getRawInput'))
    return request
  }
  if (kind === 'fastify') {
    const props = new Map<string, Value>(fastifyRequestData.map(key => [key, data]))
    for (const key of ['log', 'server', 'routeOptions', 'routeSchema', 'routeConfig']) props.set(key, external('fastify', 'request.' + key))
    return { kind: 'object', props, open: true }
  }
  const request = new Map<string, Value>(koaRequestData.map(key => [key, data]))
  for (const key of ['get', 'is', 'accepts', 'acceptsCharsets', 'acceptsEncodings', 'acceptsLanguages']) request.set(key, external('koa', 'request.' + key))
  const props = new Map<string, Value>(koaContextData.map(key => [key, data]))
  for (const key of koaContextMethods) props.set(key, external('koa', 'ctx.' + key))
  props.set('request', { kind: 'object', props: request, open: true })
  props.set('response', external('koa', 'response'))
  props.set('state', { kind: 'object', props: new Map(), open: true })
  return { kind: 'object', props, open: true }
}

/**
 * One request for the whole chain, so what a middleware stores on it (`req.locals = { user }`) is what the handler reads.
 * Express's own fields are request data. Anything else may have been put there by code Pabalu doesn't follow
 * (passport's `req.user`, a package's `req.session`), so it is unknown and calls on it are unknowns.
 */
function request(): Value {
  const props = new Map<string, Value>(requestData.map(key => [key, data]))
  for (const key of requestMethods) props.set(key, { kind: 'external', module: 'express', name: 'request.' + key })
  return { kind: 'object', props, open: true }
}

/** Walks a server route: its notes, then Express middleware and handler in order, or a Nest controller method. */
export function walkServer(walk: Walker, entry: Entry, route: ServerRoute, frame: Frame): Frame[] {
  for (const note of route.notes) walk.report(note.node, note.cause, note.reason, frame)
  if (route.framework === 'trpc') return trpc(walk, route, frame)
  return route.framework === 'nest' ? controller(walk, route, frame) : chain(walk, route.chain, frame, route.framework, route.params)
}

/** A tRPC procedure: the context function runs first (when it can be followed), then middleware and the resolver. */
function trpc(walk: Walker, route: Extract<ServerRoute, { framework: 'trpc' }>, frame: Frame): Frame[] {
  if (!route.context) return chain(walk, route.chain, frame, 'trpc')
  const site = route.context
  return walk.eval(site, frame).flatMap(path => {
    if (path.kind !== 'next') return [path]
    return call(walk, site, path.value, [unknown], path)
  }).flatMap(path => path.kind !== 'next' ? [path] : chain(walk, route.chain, path, 'trpc', undefined, path.value))
}

function call(walk: Walker, site: Node, value: Value, args: Value[], frame: Frame, receiver?: Value) {
  return walk.dispatch(site, value, frame, (target, start) => walk.invoke(target, args, site, start, true, receiver))
}

function chain(walk: Walker, nodes: Node[], frame: Frame, kind: 'express' | 'fastify' | 'koa' | 'trpc', params?: ReadonlySet<Node>, ctx?: Value): Frame[] {
  const ended: Frame[] = []
  const req = kind === 'express' ? request() : framework(kind, ctx)
  const argsOf = (node: Node): Value[] => kind === 'express' ? [req, unknown, expressNext] : kind === 'trpc' ? [req] :
    kind === 'fastify' ? [req, walk.context.fastify?.replies.size ? fastifyReply : unknown, external('fastify', 'done')] :
    params?.has(node) ? [data, req, external('koa', 'next')] : [req, external('koa', 'next')]
  let current = [frame]
  // `decorateRequest('name', fn)`: a method of every request, run with the request as `this`.
  if (kind === 'fastify' && req.kind === 'object') for (const [name, node] of walk.context.fastify?.requests ?? []) {
    if (req.props.has(name)) continue
    current = current.flatMap(start => walk.eval(node, start).map(path => {
      if (path.kind === 'next' && path.value.kind === 'fn') req.props.set(name, path.value)
      return path
    })).filter(path => { if (path.kind !== 'next') ended.push(path); return path.kind === 'next' })
  }
  for (const [i, node] of nodes.entries()) {
    walk.allow(i === nodes.length - 1 ? handlerSteps : middlewareSteps)
    const next: Frame[] = []
    for (const start of current) {
      for (const path of walk.eval(node, start)) {
        if (path.kind !== 'next') { ended.push(path); continue }
        // Fastify runs hooks and handlers with the server as `this`.
        for (const done of call(walk, node, path.value, argsOf(node), path, kind === 'fastify' ? fastifyInstance : undefined)) (done.kind === 'next' ? next : ended).push(done)
      }
    }
    current = walk.merge(node, next)
    if (i === nodes.length - 1) break
    // Pabalu doesn't follow `next`: any middleware may answer the request itself.
    for (const path of current) {
      const stopped = clone(path)
      walk.flow.step(node, 'stop', 'May answer without calling next', stopped)
      ended.push(stopped)
    }
  }
  const last = nodes.at(-1)!
  for (const path of current) if (hasPendingEdge(path)) walk.flow.step(last.getLastToken() ?? last, 'stop', 'complete', path)
  return [...ended, ...current]
}

function controller(walk: Walker, route: Extract<ServerRoute, { framework: 'nest' }>, frame: Frame): Frame[] {
  const site = route.method
  const name = route.method.getName()
  return build(walk, route.controller, site, frame, new Set()).flatMap(path => {
    if (path.kind !== 'next') return [path]
    const instance = { ...path, receiver: frame.receiver }
    return walk.member(path.value, name, site, instance).flatMap(found => found.kind === 'next' ? call(walk, site, found.value, [], found) : [found])
  }).map(path => {
    if (path.kind === 'next' && hasPendingEdge(path)) walk.flow.step(site.getLastToken() ?? site, 'stop', 'complete', path)
    return path
  })
}

/** Constructs a class the way Nest's injector would, resolving constructor parameters by their type. */
function build(walk: Walker, cls: ClassDeclaration, site: Node, frame: Frame, active: Set<ClassDeclaration>): Frame[] {
  if (active.has(cls) || active.size >= providerDepth) {
    walk.report(site, 'nest.provider', 'Pabalu stopped building injected providers here (a cycle or a long chain)', frame)
    return [settle(frame, opaqueProvider())]
  }
  if (prismaService(cls)) return [settle(frame, { kind: 'client' })]
  const ctor = cls.getConstructors().find(item => !!item.getBody()) ?? cls.getConstructors()[0]
  let states: { path: Frame; args: Value[] }[] = [{ path: frame, args: [] }]
  const inner = new Set([...active, cls])
  for (const parameter of ctor?.getParameters() ?? []) {
    states = states.flatMap(state => state.path.kind !== 'next' ? [state] :
      provider(walk, parameter, site, state.path, inner).map(path => ({ path, args: [...state.args, path.value] })))
  }
  return states.flatMap(({ path, args }) => path.kind !== 'next' ? [path] :
    walk.invoke({ kind: 'class', node: cls }, args, site, { ...path, value: unknown }, false, undefined, true))
}

function provider(walk: Walker, parameter: ParameterDeclaration, site: Node, frame: Frame, active: Set<ClassDeclaration>): Frame[] {
  for (const decorator of parameter.getDecorators()) {
    const name = decorator.getName()
    const imported = importSite(decorator.getCallExpression()?.getExpression() ?? decorator.getNameNode())
    if (name === 'InjectRepository' && imported?.module === '@nestjs/typeorm' && walk.context.typeorm) {
      const [target] = decorator.getArguments()
      if (!target) return [settle(frame, opaqueProvider())]
      return walk.eval(target, frame).map(path => {
        if (path.kind !== 'next') return path
        const entity = entityOf(walk, path.value)
        return settle(path, entity ? { kind: 'typeorm', role: 'repo', entity } : opaqueProvider())
      })
    }
    if (name === 'Inject') {
      const [token] = decorator.getArguments()
      // `@Inject(forwardRef(() => UsersService))` names a class.
      const forward = token && Node.isCallExpression(token) && token.getExpression().getText() === 'forwardRef' ? token.getArguments()[0] : undefined
      const body = forward && Node.isArrowFunction(forward) ? forward.getBody() : undefined
      const named = body && Node.isExpression(body) ? classOf(body) : undefined
      return named ? build(walk, named, site, frame, active) : [settle(frame, opaqueProvider())]
    }
    if (imported && /^@nestjs\//.test(imported.module) && /^Inject/.test(name)) return [settle(frame, opaqueProvider())]
  }
  const type = parameter.getTypeNode()
  const reference = type && Node.isTypeReference(type) ? type.getTypeName() : undefined
  if (!reference) return [settle(frame, opaqueProvider())]
  const imported = importSite(reference)
  if (imported && !imported.module.startsWith('.') && !imported.source) {
    // A class from a package that can't reach data stays a plain value: its calls are external steps.
    return [settle(frame, dataFreeModule(imported.module) ? unknown : opaqueProvider())]
  }
  const cls = classOf(reference)
  if (!cls || cls.isAbstract()) return [settle(frame, opaqueProvider())]
  return build(walk, cls, site, frame, active)
}

function classOf(node: Node): ClassDeclaration | undefined {
  const declaration = definition(unwrap(node))
  return declaration && Node.isClassDeclaration(declaration) && !declaration.getSourceFile().isDeclarationFile() ? declaration : undefined
}

/** `class PrismaService extends PrismaClient`: the usual way a Nest app holds its Prisma client. */
function prismaService(cls: ClassDeclaration) {
  const base = cls.getExtends()?.getExpression()
  const imported = base && importSite(base)
  return imported?.module === '@prisma/client' && imported.name === 'PrismaClient'
}
