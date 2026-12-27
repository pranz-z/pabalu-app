import { Node, type CallExpression, type Project } from 'ts-morph'
import { definition, functionNode, staticString, unwrap } from '../project/syntax.js'
import { joinPath, routeEntry, type RouteNote } from './routes.js'
import { flatten, handlerName, unreadPart } from './express.js'
import { moduleExports } from '../project/commonjs.js'
import { objectOf, originOf, resolver, serverSources } from './resolve.js'
import { autoloadOptions, autoloadPlan, type Plan } from './autoload.js'
import type { Entry } from '../entries/index.js'

const verbs = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'head', 'options'])
/** Hooks that run before the handler, in the order Fastify runs them. */
const before = ['onRequest', 'preParsing', 'preValidation', 'preHandler']
/** Hooks that run after it: their code can still reach data, but they are not part of the request's path to the handler. */
const after = new Set(['preSerialization', 'onSend', 'onResponse', 'onError', 'onTimeout', 'onRequestAbort'])
const cause = 'fastify.route' as const

interface Hook { phase: number; node: Node; call: Node }
interface Route { methods: string[]; path?: string; pathNode?: Node; call: CallExpression; handler?: Node; hooks: Hook[]; after: Node[]; notes: RouteNote[] }
interface Mount { parent: Handle; call: CallExpression; prefix: string | null; fp: boolean; /** Plugins that ran before it in the same scope (autoloaded `autohooks` files). */ earlier?: Handle[]; notes?: RouteNote[] }
interface Handle { key: Node; plugin: boolean; routes: Route[]; hooks: Hook[]; after: Node[]; leaks: RouteNote[]; mounts: Mount[] }
type Function = NonNullable<ReturnType<typeof functionNode>>

/** What `fastify.decorate(name, value)` puts on the server, and the parameters that stand for the server in plugins. */
export interface FastifyInstances { parameters: Set<Node>; decorators: Map<string, Node>; requests: Map<string, Node>; replies: Map<string, Node> }

/** Fastify servers and the plugins registered on them: routes, hooks and prefixes, with what can't be read flagged. */
export function discoverFastify(project: Project, symbolHashes: Record<string, string>, instances?: FastifyInstances): Entry[] {
  const handles = new Map<Node, Handle>()
  const make = (key: Node, plugin: boolean) => {
    const found = handles.get(key)
    if (found) return found
    const handle: Handle = { key, plugin, routes: [], hooks: [], after: [], leaks: [], mounts: [] }
    handles.set(key, handle)
    return handle
  }
  const isServer = (node: Node) => {
    if (!Node.isCallExpression(node)) return false
    const origin = originOf(node.getExpression())
    return origin?.module === 'fastify' && (origin.name === 'default' || origin.name === 'fastify')
  }
  const sources = serverSources(project)
  for (const source of sources) source.forEachDescendant(node => { if (isServer(node)) make(node, false) })
  if (!handles.size) return []

  // A name stands for a server or for the first parameter of a plugin function that is registered.
  const handleOf = resolver<Handle>(node => handles.get(node))
  const functionOf = resolver<Function>(node => functionNode(node))
  const receiver = (callee: Node): Node => {
    let node = unwrap(callee)
    // `app.withTypeProvider<…>().get(…)` is the same server.
    while (Node.isCallExpression(node)) {
      const inner = node.getExpression()
      if (!Node.isPropertyAccessExpression(inner) || !['withTypeProvider', 'after'].includes(inner.getName())) break
      node = unwrap(inner.getExpression())
    }
    return node
  }
  // With an autoloader, the default export of a plugin file is registered somewhere Pabalu can't see.
  if (sources.some(source => /['"](?:@fastify\/autoload|fastify-autoload)['"]/.test(source.getFullText()))) {
    for (const source of sources) {
      const exported = moduleExports(source) ?? source.getDefaultExportSymbol()?.getDeclarations()[0]
      const instance = exported && functionOf(exported)?.getParameters()[0]
      if (instance) make(instance, true)
    }
  }

  // Plugins: a project function registered on a server (or on another plugin's instance), until nothing new turns up.
  const calls = sources.flatMap(source => {
    const found: CallExpression[] = []
    source.forEachDescendant(node => {
      if (Node.isCallExpression(node) && Node.isPropertyAccessExpression(node.getExpression())) found.push(node)
    })
    return found
  })
  // `fp(plugin)` may be where the plugin is registered, or what its file exports.
  const pluginOf = resolver<{ fn: Function; fp: boolean }>(node => {
    if (Node.isCallExpression(node) && originOf(node.getExpression())?.module === 'fastify-plugin' && node.getArguments()[0]) {
      const inner = functionOf(node.getArguments()[0])
      return inner && { fn: inner, fp: true }
    }
    const fn = functionNode(node)
    return fn && { fn, fp: false }
  })
  const registered = new Set<CallExpression>()
  /** What `@fastify/autoload` registers from its folder, each file under the prefix its folder gives it. */
  function autoload(parent: Handle, call: CallExpression, plan: Plan) {
    const pluginIn = (source: Plan['files'][number]['source']) => {
      const exported = moduleExports(source) ?? source.getDefaultExportSymbol()?.getDeclarations()[0]
      const value = exported && Node.isExportAssignment(exported) ? exported.getExpression() : exported
      const plugin = value && pluginOf(value)
      const instance = plugin?.fn.getParameters()[0]
      return plugin && instance ? { handle: make(instance, true), fp: plugin.fp } : undefined
    }
    for (const { source, prefix, hooks, notes } of plan.files) {
      const plugin = pluginIn(source)
      if (!plugin) continue
      const earlier = hooks.flatMap(file => pluginIn(file)?.handle ?? [])
      plugin.handle.mounts.push({ parent, call, prefix: plugin.fp ? '' : prefix, fp: plugin.fp, earlier, notes: notes.map(note => ({ ...note, cause })) })
    }
  }
  /** Whether the options a plugin function was given can carry a prefix: spreading them passes it on. */
  const plainOptions = (parent: Handle) => parent.mounts.every(mount => mount.prefix === '')
  for (let round = 0; round < 12; round++) {
    let changed = false
    for (const call of calls) {
      if (registered.has(call)) continue
      const callee = call.getExpression()
      if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== 'register') continue
      const parent = handleOf(receiver(callee.getExpression()))
      const [argument, options] = call.getArguments()
      if (!parent || !argument) continue
      registered.add(call)
      changed = true
      const origin = originOf(argument)
      if (origin && ['@fastify/autoload', 'fastify-autoload'].includes(origin.module)) {
        const settings = autoloadOptions(options, plainOptions(parent))
        if (settings) autoload(parent, call, autoloadPlan(settings, sources))
        continue
      }
      const plugin = pluginOf(argument)
      const instance = plugin?.fn.getParameters()[0]
      if (!plugin || !instance) continue
      make(instance, true).mounts.push({ parent, call, prefix: plugin.fp ? '' : prefixOf(options), fp: plugin.fp })
    }
    if (!changed) break
  }

  if (instances) decorations(calls, node => !!handleOf(receiver(node)), instances)
  for (const handle of handles.values()) if (handle.plugin) instances?.parameters.add(handle.key)

  // Routes and hooks, in source order within each file.
  for (const call of calls) {
    const callee = call.getExpression()
    if (!Node.isPropertyAccessExpression(callee)) continue
    const method = callee.getName()
    if (!verbs.has(method) && !['route', 'addHook', 'setErrorHandler', 'setNotFoundHandler'].includes(method)) continue
    const handle = handleOf(receiver(callee.getExpression()))
    if (!handle) continue
    const args = call.getArguments()
    if (method === 'addHook') {
      const name = args[0] && staticString(args[0])
      const fn = args[1] && !Node.isSpreadElement(args[1]) ? unwrap(args[1]) : undefined
      if (!name || !fn) continue
      if (before.includes(name)) handle.hooks.push({ phase: before.indexOf(name), node: fn, call })
      else if (after.has(name)) handle.after.push(fn)
      continue
    }
    if (method === 'setErrorHandler' || method === 'setNotFoundHandler') {
      for (const arg of args) if (!Node.isSpreadElement(arg) && !Node.isObjectLiteralExpression(unwrap(arg))) handle.after.push(unwrap(arg))
      continue
    }
    const route = routeOf(call, method, args)
    if (route) handle.routes.push(route)
  }
  // A fastify-plugin plugin shares the scope of the one that registers it: what it hooks may run before these routes.
  for (const handle of handles.values()) {
    for (const mount of handle.mounts) {
      if (mount.fp && (handle.hooks.length || handle.after.length)) mount.parent.leaks.push({ node: mount.call, cause, reason: 'A fastify-plugin plugin adds hooks that may run before this route' })
    }
  }

  interface Context { prefix: string; hooks: Hook[]; after: Node[]; notes: RouteNote[] }
  /** Hooks of `handle` that run before something registered at `site`. */
  function hooksBefore(handle: Handle, site: Node) {
    const hooks: Hook[] = [], notes: RouteNote[] = [...handle.leaks]
    for (const hook of handle.hooks) {
      if (hook.call.getSourceFile() === site.getSourceFile() && hook.call.getStart() < site.getStart()) hooks.push(hook)
      else notes.push({ node: hook.call, cause, reason: 'A hook registered after this route, or in another file, may run before it' })
    }
    return { hooks, notes }
  }
  function contexts(handle: Handle, seen: Set<Handle>): Context[] {
    if (seen.has(handle) || seen.size > 12) return [{ prefix: '', hooks: [], after: [], notes: [] }]
    if (!handle.mounts.length) {
      const notes = handle.plugin ? [{ node: handle.key, cause, reason: 'This plugin is registered where Pabalu can\'t see (an autoloader, say), so its prefix and hooks are unknown' }] : []
      return [{ prefix: '', hooks: [], after: [], notes }]
    }
    const next = new Set([...seen, handle])
    return handle.mounts.flatMap(mount => {
      const here = hooksBefore(mount.parent, mount.call)
      const notes = mount.prefix === null ? [{ node: mount.call, cause, reason: 'Plugin registered under a prefix Pabalu can\'t read' }] : []
      return contexts(mount.parent, next).map(outer => ({
        prefix: joinPath(outer.prefix, mount.prefix === null ? '/' + unreadPart : mount.prefix),
        hooks: [...outer.hooks, ...here.hooks, ...(mount.earlier ?? []).flatMap(earlier => earlier.hooks)],
        after: [...outer.after, ...mount.parent.after, ...(mount.earlier ?? []).flatMap(earlier => earlier.after)],
        notes: [...outer.notes, ...here.notes, ...notes, ...(mount.notes ?? [])],
      }))
    })
  }

  const entries: Entry[] = []
  const ids = new Set<string>()
  for (const handle of handles.values()) {
    if (!handle.routes.length) continue
    const outer = contexts(handle, new Set())
    for (const route of handle.routes) {
      if (!route.handler) continue
      const own = route.path ?? '/' + unreadPart
      const local = hooksBefore(handle, route.call)
      for (const context of outer) {
        const hooks = [...context.hooks, ...local.hooks, ...route.hooks].sort((a, b) => a.phase - b.phase)
        const chain = [...hooks.map(hook => hook.node), route.handler]
        for (const method of route.methods) {
          entries.push(routeEntry({
            site: route.call, method, route: joinPath(context.prefix, own), name: handlerName(route.handler), chain,
            roots: [...chain, ...context.after, ...handle.after, ...route.after],
            notes: [...context.notes, ...local.notes, ...route.notes], framework: 'fastify',
          }, ids, symbolHashes))
        }
      }
    }
  }
  return entries
}

/** Decorators by name. A name given twice may mean either value, depending on the plugin, so it is left out. */
function decorations(calls: CallExpression[], isInstance: (node: Node) => boolean, { decorators, requests, replies }: FastifyInstances) {
  const seen = new Set<string>()
  const onRequest = new Set<string>()
  const onReply = new Set<string>()
  for (const call of calls) {
    const callee = call.getExpression()
    if (!Node.isPropertyAccessExpression(callee) || !isInstance(callee.getExpression())) continue
    if (callee.getName() === 'decorateRequest' || callee.getName() === 'decorateReply') {
      const [methods, given] = callee.getName() === 'decorateRequest' ? [requests, onRequest] : [replies, onReply]
      const [key, value] = call.getArguments()
      const name = key && staticString(key)
      if (name === undefined) continue
      // Only functions: anything else would have to run at start-up, or is filled in by a hook.
      const written = value && !Node.isSpreadElement(value) ? unwrap(value) : undefined
      if (given.has(name)) methods.delete(name)
      else if (written && (functionNode(written) || Node.isIdentifier(written))) methods.set(name, written)
      given.add(name)
    }
    if (callee.getName() !== 'decorate') continue
    const [key, value] = call.getArguments()
    const name = key && staticString(key)
    if (name === undefined) continue
    if (seen.has(name)) decorators.delete(name)
    else if (value && !Node.isSpreadElement(value) && !accessors(value)) decorators.set(name, value)
    seen.add(name)
  }
}

/** `decorate('user', { getter() {…} })` runs a function on each read instead of giving the object. */
function accessors(node: Node) {
  const value = unwrap(node)
  return Node.isObjectLiteralExpression(value) && !!(value.getProperty('getter') ?? value.getProperty('setter'))
}

/** The `prefix` a `register` call's options give: '' for none, null when it isn't a literal. */
function prefixOf(options: Node | undefined): string | null {
  if (!options) return ''
  const value = objectOf(options)
  if (!value) return null
  if (value.getProperties().some(property => Node.isSpreadAssignment(property))) return null
  const property = value.getProperty('prefix')
  if (!property) return ''
  if (!Node.isPropertyAssignment(property)) return null
  return staticString(property.getInitializerOrThrow()) ?? null
}

/** A route from `fastify.get(path, [options], handler)` or `fastify.route({ … })`. */
function routeOf(call: CallExpression, verb: string, args: Node[]): Route | undefined {
  const notes: RouteNote[] = []
  const hooks: Hook[] = []
  const trailing: Node[] = []
  let handler: Node | undefined
  let pathNode: Node | undefined
  let methodNode: Node | undefined
  let options: Node | undefined
  if (verb === 'route') {
    options = args[0]
    if (!options) return
  } else {
    if (args.length < 2) return
    pathNode = args[0]
    const middle = args.length >= 3 ? args[1] : undefined
    const last = args[args.length - 1]
    if (middle) options = middle
    else if (!functionLike(last)) options = last
    if (!options || last !== options) handler = Node.isSpreadElement(last) ? undefined : unwrap(last)
    if (Node.isSpreadElement(last)) notes.push({ node: last, cause, reason: 'A spread handler Pabalu can\'t read' })
  }
  if (options && !Node.isSpreadElement(options)) {
    const object = objectOf(options)
    if (!object) {
      notes.push({ node: options, cause, reason: 'Route options Pabalu can\'t read may add hooks to this route' })
    } else {
      for (const property of object.getProperties()) {
        if (Node.isSpreadAssignment(property)) { notes.push({ node: property, cause, reason: 'Route options spread from a value Pabalu can\'t read may add hooks to this route' }); continue }
        const key = Node.isMethodDeclaration(property) || Node.isPropertyAssignment(property) || Node.isShorthandPropertyAssignment(property) ? property.getName() : undefined
        const value = Node.isMethodDeclaration(property) ? property : Node.isPropertyAssignment(property) ? property.getInitializer() : Node.isShorthandPropertyAssignment(property) ? property.getNameNode() : undefined
        if (!key || !value) continue
        const phase = before.indexOf(key)
        if (phase >= 0) {
          for (const item of flatten(value)) {
            if (Node.isSpreadElement(item)) notes.push({ node: item, cause, reason: 'Spread hooks Pabalu can\'t list' })
            else hooks.push({ phase, node: item, call })
          }
        } else if (after.has(key)) trailing.push(...flatten(value).filter(item => !Node.isSpreadElement(item)))
        else if (key === 'handler') handler = unwrap(value)
        else if (key === 'method') methodNode = value
        else if (verb === 'route' && (key === 'url' || key === 'path')) pathNode = value
      }
    }
  }
  let methods: string[] = []
  if (verb === 'route') {
    const names = methodNode ? methodList(methodNode) : undefined
    if (!names) {
      notes.push({ node: methodNode ?? call, cause, reason: 'Route method Pabalu can\'t read' })
      methods = ['ALL']
    } else methods = names
  } else methods = [verb === 'all' ? 'ALL' : verb.toUpperCase()]
  const path = pathNode ? staticString(pathNode) : undefined
  if (path === undefined) notes.push({ node: pathNode ?? call, cause, reason: 'Route path Pabalu can\'t read' })
  return { methods, path, pathNode, call, handler, hooks, after: trailing, notes }
}

function functionLike(node: Node) {
  const value = unwrap(node)
  if (functionNode(value)) return true
  if (Node.isObjectLiteralExpression(value)) return false
  if (!Node.isIdentifier(value) && !Node.isPropertyAccessExpression(value)) return false
  const declaration = definition(value)
  if (declaration && (functionNode(declaration) || Node.isClassDeclaration(declaration))) return true
  if (objectOf(value)) return false
  return true
}

/** `'GET'`, `['PUT', 'PATCH']`: the methods a route names, or undefined when they aren't literals. */
function methodList(node: Node): string[] | undefined {
  const value = unwrap(node)
  const one = staticString(value)
  if (one !== undefined) return [one.toUpperCase()]
  if (!Node.isArrayLiteralExpression(value)) return
  const names = value.getElements().map(item => staticString(item))
  return names.length && names.every(name => name !== undefined) ? names.map(name => name!.toUpperCase()) : undefined
}
