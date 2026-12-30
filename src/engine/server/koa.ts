import { Node, type CallExpression, type NewExpression, type Project, type ParameterDeclaration } from 'ts-morph'
import { definition, functionNode, staticString, unwrap } from '../project/syntax.js'
import { joinPath, routeEntry, type RouteNote } from './routes.js'
import { applies, flatten, handlerName, unreadPart } from './express.js'
import { objectOf, originOf, resolver, serverSources } from './resolve.js'
import type { Entry } from '../entries/index.js'

const verbs = new Set(['get', 'post', 'put', 'patch', 'delete', 'del', 'all', 'head', 'options'])
const chained = new Set([...verbs, 'use', 'prefix', 'param', 'allowedMethods', 'register'])
const cause = 'koa.route' as const

interface Route { kind: 'route'; method: string; path?: string; call: CallExpression; handlers: Node[]; notes: RouteNote[] }
interface Use { kind: 'use'; path?: string | null; call: CallExpression; items: { node: Node; handle?: Handle }[] }
interface Param { name: string | undefined; handler: Node | undefined; call: CallExpression }
interface Handle { node: CallExpression | NewExpression | ParameterDeclaration; router: boolean; prefixes: (string | null)[]; items: (Route | Use)[]; params: Param[]; mounts: { parent: Handle; use: Use; at: number }[] }

/** Koa apps and `@koa/router` / `koa-router` routers: routes, prefixes, mounts, `router.use` and `router.param`. */
export function discoverKoa(project: Project, symbolHashes: Record<string, string>): Entry[] {
  const handles = new Map<Node, Handle>()
  const kindOf = (node: Node): 'app' | 'router' | undefined => {
    // `function init(app: Koa) { app.use(…) }`: the parameter is an app made somewhere else.
    if (Node.isParameterDeclaration(node)) {
      const type = node.getTypeNode()
      const named = Node.isTypeReference(type) ? originOf(type.getTypeName()) : undefined
      return named?.module === 'koa' && named.name === 'default' ? 'app' : undefined
    }
    if (!Node.isCallExpression(node) && !Node.isNewExpression(node)) return
    const origin = originOf(node.getExpression())
    if (!origin) return
    if (origin.module === 'koa' && (origin.name === 'default' || origin.name === 'Koa')) return 'app'
    if ((origin.module === '@koa/router' || origin.module === 'koa-router') && (origin.name === 'default' || origin.name === 'Router')) return 'router'
  }
  const sources = serverSources(project)
  for (const source of sources) {
    source.forEachDescendant(node => {
      const kind = kindOf(node)
      if (!kind || !(Node.isCallExpression(node) || Node.isNewExpression(node) || Node.isParameterDeclaration(node))) return
      const options = kind === 'router' && !Node.isParameterDeclaration(node) ? node.getArguments()[0] : undefined
      handles.set(node, { node, router: kind === 'router', prefixes: options ? [prefixOption(options)].filter(item => item !== undefined) : [], items: [], params: [], mounts: [] })
    })
  }
  if (!handles.size) return []
  const handleOf: (node: Node | undefined) => Handle | undefined = resolver<Handle>(node => handles.get(node) ?? passed(node))

  const isFunction = (node: Node) => Node.isFunctionDeclaration(node) || Node.isArrowFunction(node) || Node.isFunctionExpression(node)
  // `module.exports = router => {…}` names the whole assignment as the export's declaration.
  const functionOf = resolver<Node>(node => {
    const value = Node.isBinaryExpression(node) ? unwrap(node.getRight()) : node
    return isFunction(value) ? value : undefined
  })
  let calls: Map<Node, CallExpression[]> | undefined
  const passing = new Set<Node>()
  /** `function routes(router) {…}` called as `routes(router)`: the parameter is that router, when every call passes the same one. */
  function passed(node: Node): Handle | undefined {
    if (!Node.isParameterDeclaration(node) || passing.has(node)) return
    const owner = node.getParent()
    if (!Node.isFunctionDeclaration(owner) && !Node.isArrowFunction(owner) && !Node.isFunctionExpression(owner)) return
    if (!calls) {
      calls = new Map()
      for (const source of sources) {
        source.forEachDescendant(call => {
          if (!Node.isCallExpression(call) || !call.getArguments().length) return
          const target = functionOf(call.getExpression())
          if (target) calls!.set(target, [...calls!.get(target) ?? [], call])
        })
      }
    }
    passing.add(node)
    const at = owner.getParameters().indexOf(node)
    const given = new Set((calls.get(owner) ?? []).map(call => handleOf(call.getArguments()[at])))
    passing.delete(node)
    return given.size === 1 ? [...given][0] : undefined
  }

  /** `router.routes()` gives the router; `mount('/x', router.routes())` too, with its path. */
  function routerOf(node: Node): Handle | undefined {
    const value = unwrap(node)
    if (!Node.isCallExpression(value)) return
    const callee = value.getExpression()
    return Node.isPropertyAccessExpression(callee) && ['routes', 'middleware'].includes(callee.getName()) ? handleOf(callee.getExpression()) : undefined
  }
  const isMount = (node: Node): node is CallExpression => {
    const value = unwrap(node)
    return Node.isCallExpression(value) && originOf(value.getExpression())?.module === 'koa-mount' && value.getArguments().length >= 1
  }
  const allowedMethods = (node: Node) => {
    const value = unwrap(node)
    if (!Node.isCallExpression(value)) return false
    const callee = value.getExpression()
    return Node.isPropertyAccessExpression(callee) && callee.getName() === 'allowedMethods' && !!handleOf(callee.getExpression())
  }

  /** Arrays, and `koa-compose([a, b])` given here or kept in a variable, as the middleware they run in order. */
  function expand(node: Node, seen = new Set<Node>()): Node[] {
    return flatten(node).flatMap(item => {
      const declaration = Node.isIdentifier(item) || Node.isPropertyAccessExpression(item) ? definition(item) : undefined
      const init = declaration && Node.isVariableDeclaration(declaration) ? declaration.getInitializer() : undefined
      const value = init ? unwrap(init) : item
      if (!Node.isCallExpression(value) || seen.has(value) || originOf(value.getExpression())?.module !== 'koa-compose') return [item]
      const [first] = value.getArguments()
      const list = first && unwrap(first)
      // A list built at run time stays as it is, so the route says it can't be followed.
      return list && Node.isArrayLiteralExpression(list) ? expand(list, new Set([...seen, value])) : [item]
    })
  }

  /** `router()`, where `const router = combineRouters(a, b)` from `koa-combine-routers`: the routers it mounts, when all are known. */
  function combined(node: Node) {
    const value = unwrap(node)
    if (!Node.isCallExpression(value) || value.getArguments().length) return
    const callee = value.getExpression()
    const declaration = Node.isIdentifier(callee) || Node.isPropertyAccessExpression(callee) ? definition(callee) : undefined
    const init = declaration && Node.isVariableDeclaration(declaration) ? declaration.getInitializer() : undefined
    const made = init && unwrap(init)
    if (!made || !Node.isCallExpression(made) || originOf(made.getExpression())?.module !== 'koa-combine-routers') return
    const items = made.getArguments().flatMap(flatten).map(item => ({ node: item, handle: Node.isSpreadElement(item) ? undefined : handleOf(item) }))
    return items.length && items.every(item => item.handle?.router) ? items : undefined
  }

  // Registrations, in source order within each file.
  for (const source of sources) {
    source.forEachDescendant(node => {
      if (!Node.isCallExpression(node)) return
      const callee = node.getExpression()
      if (!Node.isPropertyAccessExpression(callee)) return
      const method = callee.getName()
      if (!chained.has(method)) return
      // `app.use(a).use(b)` and `router.get(a).post(b)` chain on the same handle.
      let receiver: Node = callee.getExpression()
      while (Node.isCallExpression(receiver)) {
        const inner = receiver.getExpression()
        if (!Node.isPropertyAccessExpression(inner) || !chained.has(inner.getName())) break
        receiver = inner.getExpression()
      }
      const handle = handleOf(receiver)
      if (!handle) return
      const args = node.getArguments()
      if (method === 'prefix') {
        if (handle.router) handle.prefixes.push(args[0] ? staticString(args[0]) ?? null : null)
        return
      }
      if (method === 'param') {
        const handler = args[1] && !Node.isSpreadElement(args[1]) ? args[1] : undefined
        handle.params.push({ name: args[0] && staticString(args[0]), handler, call: node })
        return
      }
      if (method === 'use') {
        let path: string | null | undefined
        let rest = args
        const first = args[0]
        if (args.length === 1 && isMount(first)) {
          const mounted = unwrap(first) as CallExpression
          const [at, inner] = mounted.getArguments()
          // `mount(app)` mounts at the root.
          path = inner ? staticString(at) ?? null : undefined
          rest = [inner ?? at]
          const app = Node.isSpreadElement(rest[0]) ? undefined : handleOf(rest[0])
          // Koa apps are mounted as they are, routers through `routes()`.
          if (app && !app.router) {
            handle.items.push({ kind: 'use', path, call: node, items: [{ node: rest[0], handle: app }] })
            return
          }
        } else if (first && args.length > 1 && staticString(first) !== undefined) {
          path = staticString(first)
          rest = args.slice(1)
        } else if (first && args.length > 1 && !routerOf(first) && !callable(first)) {
          path = null
          rest = args.slice(1)
        }
        const items = rest.flatMap(item => expand(item)).filter(item => !allowedMethods(item)).flatMap(item => combined(item) ?? [{ node: item, handle: Node.isSpreadElement(item) ? undefined : routerOf(item) }])
        handle.items.push({ kind: 'use', path, call: node, items })
        return
      }
      // `router.register('/path', ['GET', 'POST'], handlers)`.
      if (method === 'register') {
        if (!handle.router || args.length < 3) return
        const [pathNode, methodsNode] = args
        const list = unwrap(methodsNode)
        const names = Node.isArrayLiteralExpression(list) ? list.getElements().map(item => staticString(item)) : undefined
        const handlers = expand(args[2])
        const notes: RouteNote[] = []
        const path = staticString(pathNode)
        if (path === undefined) notes.push({ node: pathNode, cause, reason: 'Route path Pabalu can\'t read' })
        const read = !!names && names.every(name => name !== undefined)
        if (!read) notes.push({ node: methodsNode, cause, reason: 'Route method Pabalu can\'t read' })
        for (const item of handlers) if (Node.isSpreadElement(item)) notes.push({ node: item, cause, reason: 'Spread handlers Pabalu can\'t list' })
        for (const name of read ? names : ['ALL']) handle.items.push({ kind: 'route', method: name!.toUpperCase(), path, call: node, handlers: handlers.filter(item => !Node.isSpreadElement(item)), notes })
        return
      }
      if (!handle.router || !verbs.has(method) || args.length < 2) return
      // `router.get('name', '/path', handler)` names the route first.
      const named = args.length >= 3 && staticString(args[1]) !== undefined
      const pathNode = named ? args[1] : args[0]
      const handlers = args.slice(named ? 2 : 1).flatMap(item => expand(item))
      const notes: RouteNote[] = []
      const path = staticString(pathNode)
      if (path === undefined) notes.push({ node: pathNode, cause, reason: 'Route path Pabalu can\'t read' })
      for (const item of handlers) if (Node.isSpreadElement(item)) notes.push({ node: item, cause, reason: 'Spread handlers Pabalu can\'t list' })
      handle.items.push({ kind: 'route', method: method === 'all' ? 'ALL' : method === 'del' ? 'DELETE' : method.toUpperCase(), path, call: node, handlers: handlers.filter(item => !Node.isSpreadElement(item)), notes })
    })
  }
  for (const handle of handles.values()) {
    for (const item of handle.items) {
      if (item.kind !== 'use') continue
      for (const [at, child] of item.items.entries()) if (child.handle && child.handle !== handle) child.handle.mounts.push({ parent: handle, use: item, at })
    }
  }

  /** What a router's own prefix adds to its routes. */
  function ownPrefix(handle: Handle): { text: string; notes: RouteNote[] } {
    if (!handle.prefixes.length) return { text: '', notes: [] }
    const site = handle.node
    if (handle.prefixes.length > 1) return { text: '/' + unreadPart, notes: [{ node: site, cause, reason: 'Router prefix set more than once, which Pabalu doesn\'t combine' }] }
    const [prefix] = handle.prefixes
    return prefix === null ? { text: '/' + unreadPart, notes: [{ node: site, cause, reason: 'Router prefix Pabalu can\'t read' }] } : { text: prefix, notes: [] }
  }

  interface Context { prefix: string; chain: Node[]; notes: RouteNote[] }
  /** Middleware of `handle` that runs before `site`, for a request whose path below `handle` starts with `path`. */
  function before(handle: Handle, site: CallExpression, path: string | undefined, upTo?: { use: Use; at: number }) {
    const chain: Node[] = [], notes: RouteNote[] = []
    for (const use of handle.items) {
      if (use.kind !== 'use') continue
      const middleware = use.items.filter(item => !item.handle)
      const own = upTo?.use === use
      const plain = middleware.filter(item => !(own && use.items.indexOf(item) > upTo!.at))
      if (!plain.length) continue
      const sameFile = use.call.getSourceFile() === site.getSourceFile()
      if (!own && sameFile && use.call.getStart() > site.getStart()) continue
      const match = applies(use.path, path)
      if (!own && !sameFile) {
        notes.push({ node: use.call, cause, reason: 'Middleware registered in another file may run before this route' })
        continue
      }
      if (match === undefined) {
        notes.push({ node: use.call, cause, reason: 'Middleware mounted at a path Pabalu can\'t read may run before this route' })
        continue
      }
      if (match) chain.push(...plain.map(item => item.node))
    }
    return { chain, notes }
  }

  function contexts(handle: Handle, seen: Set<Handle>): Context[] {
    if (seen.has(handle) || seen.size > 12) return [{ prefix: '', chain: [], notes: [] }]
    if (!handle.mounts.length) {
      const notes = handle.router ? [{ node: handle.node, cause, reason: 'This router is mounted where Pabalu can\'t see, so its prefix and middleware are unknown' }] : []
      return [{ prefix: '', chain: [], notes }]
    }
    const next = new Set([...seen, handle])
    return handle.mounts.flatMap(mount => {
      const mountPath = mount.use.path === undefined ? '' : mount.use.path === null ? '/' + unreadPart : mount.use.path
      const here = before(mount.parent, mount.use.call, mountPath, mount)
      const notes: RouteNote[] = mount.use.path === null ? [{ node: mount.use.call, cause, reason: 'Router mounted under a path Pabalu can\'t read' }] : []
      const parentPrefix = ownPrefix(mount.parent)
      return contexts(mount.parent, next).map(outer => ({
        prefix: joinPath(outer.prefix, parentPrefix.text, mountPath),
        chain: [...outer.chain, ...here.chain],
        notes: [...outer.notes, ...here.notes, ...parentPrefix.notes, ...notes],
      }))
    })
  }

  /** Param handlers of `handle` for a route path, in the order the path names them. */
  function paramHandlers(handle: Handle, path: string) {
    const chain: Node[] = [], notes: RouteNote[] = []
    const names = [...path.matchAll(/:(\w+)/g)].map(match => match[1])
    for (const param of handle.params) {
      if (param.name === undefined || !param.handler) {
        if (names.length) notes.push({ node: param.call, cause, reason: 'Param handler Pabalu can\'t read may run before this route' })
        continue
      }
      if (names.includes(param.name)) chain.push(param.handler)
    }
    const order = (handler: Node) => names.indexOf(handle.params.find(param => param.handler === handler)?.name ?? '')
    chain.sort((a, b) => order(a) - order(b))
    return { chain, notes }
  }

  const entries: Entry[] = []
  const ids = new Set<string>()
  for (const handle of handles.values()) {
    const routes = handle.items.filter((item): item is Route => item.kind === 'route')
    if (!routes.length) continue
    const outer = contexts(handle, new Set())
    const prefix = ownPrefix(handle)
    for (const route of routes) {
      const own = route.path ?? '/' + unreadPart
      const local = before(handle, route.call, own)
      const params = paramHandlers(handle, own)
      if (!route.handlers.length) continue
      for (const context of outer) {
        const chain = [...context.chain, ...local.chain, ...params.chain, ...route.handlers]
        entries.push(routeEntry({
          site: route.call, method: route.method, route: joinPath(context.prefix, prefix.text, own), name: handlerName(route.handlers.at(-1)!),
          chain, roots: chain, params: new Set(params.chain),
          notes: [...context.notes, ...prefix.notes, ...local.notes, ...params.notes, ...route.notes], framework: 'koa',
        }, ids, symbolHashes))
      }
    }
  }
  return entries
}

/** The prefix in `new Router({ prefix })`: a literal, or null when it can't be read. Undefined when there is none. */
function prefixOption(options: Node): string | null | undefined {
  const value = objectOf(options)
  if (!value) return null
  if (value.getProperties().some(property => Node.isSpreadAssignment(property))) return null
  const property = value.getProperty('prefix')
  if (!property) return undefined
  if (!Node.isPropertyAssignment(property)) return null
  return staticString(property.getInitializerOrThrow()) ?? null
}

/** A `use` argument that can't be a path: a function or a call that makes one. */
function callable(node: Node) {
  const value = unwrap(node)
  if (functionNode(value) || Node.isCallExpression(value) || Node.isArrayLiteralExpression(value)) return true
  if (!Node.isIdentifier(value) && !Node.isPropertyAccessExpression(value)) return false
  const declaration = definition(value)
  if (!declaration) return false
  return !!functionNode(declaration) || (Node.isVariableDeclaration(declaration) && !!declaration.getInitializer() && !Node.isStringLiteral(declaration.getInitializer()!))
}
