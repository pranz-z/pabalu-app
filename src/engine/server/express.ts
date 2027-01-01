import { Node, SyntaxKind, type CallExpression, type Project, type SourceFile } from 'ts-morph'
import { definition, functionNode, importSite, staticString, unwrap } from '../project/syntax.js'
import { moduleExports, requiredModule, requiredSource } from '../project/commonjs.js'
import { joinPath, routeEntry, type RouteNote } from './routes.js'
import { passedTo, serverSources } from './resolve.js'
import type { Entry } from '../entries/index.js'

const verbs = new Set(['get', 'post', 'put', 'patch', 'delete', 'all'])
/** Shown in a path where Pabalu couldn't read a part. */
export const unreadPart = '…'

interface Route { kind: 'route'; method: string; path?: string; pathNode?: Node; call: CallExpression; handlers: Node[]; notes: RouteNote[] }
interface Use { kind: 'use'; path?: string | null; call: CallExpression; items: { node: Node; handle?: Handle }[] }
interface Param { name: string | undefined; handler: Node | undefined; call: CallExpression }
interface Handle { node: CallExpression; items: (Route | Use)[]; params: Param[]; mounts: { parent: Handle; use: Use; at: number }[] }

/** What `express`, imported or required, gives at this name: the app factory or `Router`. */
function expressName(node: Node, depth = 0): 'default' | 'Router' | undefined {
  node = unwrap(node)
  if (depth > 6) return
  const imported = importSite(node)
  if (imported) {
    if (imported.module !== 'express') return
    if (imported.name === 'default' || imported.name === '*') return 'default'
    return imported.name === 'Router' ? 'Router' : undefined
  }
  if (Node.isPropertyAccessExpression(node)) {
    return node.getName() === 'Router' && expressName(node.getExpression(), depth + 1) === 'default' ? 'Router' : undefined
  }
  if (Node.isCallExpression(node)) return requiredModule(node) === 'express' ? 'default' : undefined
  if (!Node.isIdentifier(node)) return
  const declaration = node.getSymbol()?.getDeclarations()[0]
  if (Node.isVariableDeclaration(declaration) && Node.isIdentifier(declaration.getNameNode())) {
    const init = declaration.getInitializer()
    return init ? expressName(init, depth + 1) : undefined
  }
  if (Node.isBindingElement(declaration)) {
    const owner = declaration.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getInitializer()
    const key = declaration.getPropertyNameNode()?.getText() ?? declaration.getName()
    return owner && key === 'Router' && requiredModule(unwrap(owner)) === 'express' ? 'Router' : undefined
  }
}

export function discoverExpress(project: Project, symbolHashes: Record<string, string>): Entry[] {
  const handles = new Map<CallExpression, Handle>()

  function creator(node: Node): CallExpression | undefined {
    if (!Node.isCallExpression(node)) return
    const name = expressName(node.getExpression())
    return name ? node : undefined
  }

  /** The `express()` or `Router()` call a name stands for, through bindings, imports and exports. */
  function handleOf(node: Node | undefined, depth = 0): Handle | undefined {
    if (!node || depth > 10) return
    node = unwrap(node)
    const made = creator(node)
    if (made) return handles.get(made)
    if (Node.isCallExpression(node)) {
      const source = requiredSource(node)
      return source ? handleOf(moduleExports(source), depth + 1) : undefined
    }
    if (Node.isPropertyAccessExpression(node)) {
      const base = objectOf(node.getExpression(), depth + 1)
      const property = base?.getProperty(node.getName())
      if (Node.isPropertyAssignment(property)) return handleOf(property.getInitializer(), depth + 1)
      if (Node.isShorthandPropertyAssignment(property)) return handleOf(property.getNameNode(), depth + 1)
      // `routes.users` on `import * as routes`; a property found only through its type is not trusted.
      return importSite(node.getExpression())?.name === '*' ? handleOf(definition(node), depth + 1) : undefined
    }
    if (Node.isIdentifier(node)) {
      const parent = node.getParent()
      const symbol = Node.isShorthandPropertyAssignment(parent) ? parent.getValueSymbol() : node.getSymbol()
      const declaration = (symbol?.isAlias() ? symbol.getAliasedSymbol() : symbol)?.getDeclarations()[0]
      return declaration === node ? undefined : handleOf(declaration, depth + 1)
    }
    if (Node.isVariableDeclaration(node)) {
      if (!Node.isIdentifier(node.getNameNode())) return
      return handleOf(node.getInitializer(), depth + 1)
    }
    if (Node.isBindingElement(node)) {
      const owner = node.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getInitializer()
      const base = owner && objectOf(owner, depth + 1)
      const property = base?.getProperty(node.getPropertyNameNode()?.getText() ?? node.getName())
      if (Node.isPropertyAssignment(property)) return handleOf(property.getInitializer(), depth + 1)
      if (Node.isShorthandPropertyAssignment(property)) return handleOf(property.getNameNode(), depth + 1)
      return
    }
    if (Node.isParameterDeclaration(node)) return passed(node)
    if (Node.isExportAssignment(node)) return handleOf(node.getExpression(), depth + 1)
    if (Node.isPropertyAssignment(node)) return handleOf(node.getInitializer(), depth + 1)
    if (Node.isShorthandPropertyAssignment(node)) return handleOf(node.getNameNode(), depth + 1)
    if (Node.isSourceFile(node)) return handleOf(moduleExports(node), depth + 1)
  }

  /** The object literal a CommonJS export, a `require` or a `const` stands for. */
  function objectOf(node: Node, depth: number): import('ts-morph').ObjectLiteralExpression | undefined {
    if (depth > 10) return
    node = unwrap(node)
    if (Node.isObjectLiteralExpression(node)) return node
    if (Node.isCallExpression(node)) {
      const source = requiredSource(node)
      const value = source && moduleExports(source)
      return value ? objectOf(value, depth + 1) : undefined
    }
    if (Node.isIdentifier(node)) {
      const declaration = definition(node)
      if (Node.isVariableDeclaration(declaration) && declaration.getInitializer()) return objectOf(declaration.getInitializerOrThrow(), depth + 1)
    }
  }

  const sources = serverSources(project)
  const passed = passedTo<Handle>(sources, node => handleOf(node))
  for (const source of sources) {
    source.forEachDescendant(node => {
      const made = creator(node)
      if (made) handles.set(made, { node: made, items: [], params: [], mounts: [] })
    })
  }
  if (!handles.size) return []

  // Registrations, in source order within each file.
  for (const source of sources) {
    source.forEachDescendant(node => {
      if (!Node.isCallExpression(node)) return
      const callee = node.getExpression()
      if (!Node.isPropertyAccessExpression(callee)) return
      const method = callee.getName()
      if (!verbs.has(method) && method !== 'use' && method !== 'param') return
      // `app.get(a).post(b)` and `router.route(path).get(a)` chain on the same handle.
      let receiver: Node = callee.getExpression()
      let routePath: Node | undefined
      while (Node.isCallExpression(receiver)) {
        const inner = receiver.getExpression()
        if (!Node.isPropertyAccessExpression(inner)) break
        if (inner.getName() === 'route' && !routePath) { routePath = receiver.getArguments()[0] ?? receiver; receiver = inner.getExpression(); break }
        if (!verbs.has(inner.getName())) break
        receiver = inner.getExpression()
      }
      const handle = handleOf(receiver)
      if (!handle) return
      const args = node.getArguments()
      if (method === 'param') {
        // `router.param('id', load)` runs `load` before every route of this router whose path has `:id`.
        if (routePath) return
        const handler = args[1] && !Node.isSpreadElement(args[1]) ? args[1] : undefined
        handle.params.push({ name: args[0] && staticString(args[0]), handler, call: node })
        return
      }
      if (method === 'use') {
        if (routePath) return
        // `routes.forEach(route => router.use(route.path, route.route))` over a constant table mounts each row.
        for (const row of tableRows(node) ?? [args]) {
          const first = row[0]
          const literal = first && staticString(first)
          const pathLike = first && (literal !== undefined || (row.length > 1 && !handleOf(first) && !callable(first)))
          const items = (pathLike ? row.slice(1) : row).flatMap(flatten).map(item => ({ node: item, handle: Node.isSpreadElement(item) ? undefined : handleOf(item) }))
          handle.items.push({ kind: 'use', path: pathLike ? literal ?? null : undefined, call: node, items })
        }
        return
      }
      const pathNode = routePath ?? args[0]
      if (!routePath && args.length < 2) return // `app.get('setting')` reads a setting.
      const handlers = (routePath ? args : args.slice(1)).flatMap(flatten)
      const notes: RouteNote[] = []
      const path = pathNode ? staticString(pathNode) : undefined
      if (path === undefined) notes.push({ node: pathNode ?? node, cause: 'express.route', reason: 'Route path Pabalu can\'t read' })
      for (const item of handlers) if (Node.isSpreadElement(item)) notes.push({ node: item, cause: 'express.route', reason: 'Spread handlers Pabalu can\'t list' })
      handle.items.push({ kind: 'route', method: method === 'all' ? 'ALL' : method.toUpperCase(), path, pathNode, call: node,
        handlers: handlers.filter(item => !Node.isSpreadElement(item)), notes })
    })
  }
  for (const handle of handles.values()) {
    for (const item of handle.items) {
      if (item.kind !== 'use') continue
      for (const [at, child] of item.items.entries()) if (child.handle && child.handle !== handle) child.handle.mounts.push({ parent: handle, use: item, at })
    }
  }

  interface Context { prefix: string; chain: Node[]; errors: Node[]; notes: RouteNote[] }
  /** Middleware of `handle` that runs before `site`, for a request whose path below `handle` starts with `path`. */
  function before(handle: Handle, site: CallExpression, path: string | undefined, upTo?: { use: Use; at: number }) {
    const chain: Node[] = [], errors: Node[] = [], notes: RouteNote[] = []
    for (const use of handle.items) {
      if (use.kind !== 'use') continue
      const middleware = use.items.filter(item => !item.handle)
      const own = upTo?.use === use
      if (!middleware.length && !own) continue
      const errorHandlers = middleware.filter(item => isErrorHandler(item.node))
      const plain = middleware.filter(item => !isErrorHandler(item.node) && !(own && use.items.indexOf(item) > upTo!.at))
      // Error handlers can run for any route below, wherever they are registered.
      if (applies(use.path, path) === true) errors.push(...errorHandlers.map(item => item.node))
      if (!plain.length) continue
      const sameFile = use.call.getSourceFile() === site.getSourceFile()
      if (!own && sameFile && use.call.getStart() > site.getStart()) continue
      const match = applies(use.path, path)
      if (!own && !sameFile) {
        notes.push({ node: use.call, cause: 'express.route', reason: 'Middleware registered in another file may run before this route' })
        continue
      }
      if (match === undefined) {
        notes.push({ node: use.call, cause: 'express.route', reason: 'Middleware mounted at a path Pabalu can\'t read may run before this route' })
        continue
      }
      if (match) chain.push(...plain.map(item => item.node))
    }
    return { chain, errors, notes }
  }

  function contexts(handle: Handle, seen: Set<Handle>): Context[] {
    if (seen.has(handle) || seen.size > 12) return [{ prefix: '', chain: [], errors: [], notes: [] }]
    if (!handle.mounts.length) return [{ prefix: '', chain: [], errors: [], notes: [] }]
    const next = new Set([...seen, handle])
    return handle.mounts.flatMap(mount => {
      const mountPath = mount.use.path === undefined ? '' : mount.use.path === null ? '/' + unreadPart : mount.use.path
      const here = before(mount.parent, mount.use.call, mountPath, mount)
      const notes = mount.use.path === null ? [{ node: mount.use.call, cause: 'express.route' as const, reason: 'Router mounted under a prefix Pabalu can\'t read' }] : []
      return contexts(mount.parent, next).map(outer => ({
        prefix: joinPath(outer.prefix, mountPath),
        chain: [...outer.chain, ...here.chain],
        errors: [...outer.errors, ...here.errors],
        notes: [...outer.notes, ...here.notes, ...notes],
      }))
    })
  }

  /** Param handlers of `handle` for a route path, in the order the path names them. */
  function paramHandlers(handle: Handle, path: string) {
    const chain: Node[] = [], notes: RouteNote[] = []
    const names = [...path.matchAll(/:(\w+)/g)].map(match => match[1])
    for (const param of handle.params) {
      if (param.name === undefined || !param.handler) {
        if (names.length) notes.push({ node: param.call, cause: 'express.route', reason: 'Param handler Pabalu can\'t read may run before this route' })
        continue
      }
      if (names.includes(param.name)) chain.push(param.handler)
    }
    chain.sort((a, b) => names.indexOf(nameOf(a)) - names.indexOf(nameOf(b)))
    return { chain, notes }
    function nameOf(handler: Node) { return handle.params.find(param => param.handler === handler)?.name ?? '' }
  }

  const entries: Entry[] = []
  const ids = new Set<string>()
  for (const handle of handles.values()) {
    const routes = handle.items.filter((item): item is Route => item.kind === 'route')
    if (!routes.length) continue
    const outer = contexts(handle, new Set())
    for (const route of routes) {
      const own = route.path ?? '/' + unreadPart
      const local = before(handle, route.call, own)
      const params = paramHandlers(handle, own)
      for (const context of outer) {
        const chain = [...context.chain, ...local.chain, ...params.chain, ...route.handlers]
        if (!route.handlers.length) continue
        const entry = routeEntry({
          site: route.call, method: route.method, route: joinPath(context.prefix, own), name: handlerName(route.handlers.at(-1)!),
          chain, roots: [...chain, ...context.errors, ...local.errors], notes: [...context.notes, ...local.notes, ...params.notes, ...route.notes], framework: 'express',
        }, ids, symbolHashes)
        entries.push(entry)
      }
    }
  }
  return entries
}

/**
 * For a call inside `table.forEach(row => …)` or `.map`, where `table` is a constant array of object literals:
 * the call's arguments with `row.key` (or a destructured `key`) replaced by each row's value.
 */
function tableRows(call: CallExpression): Node[][] | undefined {
  const callback = call.getFirstAncestor(item => Node.isArrowFunction(item) || Node.isFunctionExpression(item))
  if (!callback || !(Node.isArrowFunction(callback) || Node.isFunctionExpression(callback))) return
  const loop = callback.getParent()
  if (!Node.isCallExpression(loop) || loop.getArguments()[0] !== callback) return
  const member = loop.getExpression()
  if (!Node.isPropertyAccessExpression(member) || !['forEach', 'map'].includes(member.getName())) return
  const table = unwrap(member.getExpression())
  const declaration = Node.isIdentifier(table) ? definition(table) : undefined
  const init = Node.isVariableDeclaration(declaration) ? declaration.getInitializer() : Node.isArrayLiteralExpression(table) ? table : undefined
  const list = init && unwrap(init)
  if (!list || !Node.isArrayLiteralExpression(list)) return
  const rows = list.getElements().map(item => unwrap(item))
  if (!rows.every(Node.isObjectLiteralExpression)) return
  const parameter = callback.getParameters()[0]
  if (!parameter) return
  const name = parameter.getNameNode()
  const keyOf = (node: Node): string | undefined => {
    const value = unwrap(node)
    if (Node.isPropertyAccessExpression(value) && Node.isIdentifier(name) && value.getExpression().getText() === name.getText()) return value.getName()
    if (Node.isIdentifier(value) && Node.isObjectBindingPattern(name)) {
      const element = name.getElements().find(item => item.getName() === value.getText())
      return element && (element.getPropertyNameNode()?.getText() ?? element.getName())
    }
  }
  const args = call.getArguments()
  if (!args.some(arg => keyOf(arg) !== undefined)) return
  return rows.map(row => args.map(arg => {
    const key = keyOf(arg)
    if (key === undefined) return arg
    const property = (row as import('ts-morph').ObjectLiteralExpression).getProperty(key)
    if (Node.isPropertyAssignment(property)) return property.getInitializerOrThrow()
    if (Node.isShorthandPropertyAssignment(property)) return property.getNameNode()
    return arg
  }))
}

export function flatten(node: Node): Node[] {
  const value = unwrap(node)
  return Node.isArrayLiteralExpression(value) ? value.getElements().flatMap(flatten) : [value]
}

/** A `use` argument that can't be a path: a function or a call that makes one. */
function callable(node: Node) {
  const value = unwrap(node)
  if (functionNode(value) || Node.isCallExpression(value) || Node.isArrayLiteralExpression(value)) return true
  if (!Node.isIdentifier(value) && !Node.isPropertyAccessExpression(value)) return false
  // With more arguments after it, a first argument that isn't plainly a function is a path Pabalu can't read.
  const declaration = definition(value)
  if (!declaration) return false
  if (functionNode(declaration) || Node.isClassDeclaration(declaration)) return true
  const init = Node.isVariableDeclaration(declaration) || Node.isPropertyAssignment(declaration) ? declaration.getInitializer() : undefined
  const inner = init && unwrap(init)
  return !!inner && (!!functionNode(inner) || Node.isCallExpression(inner) || Node.isIdentifier(inner) || Node.isPropertyAccessExpression(inner))
}

/** Error-handling middleware takes four parameters. */
function isErrorHandler(node: Node) {
  const value = unwrap(node)
  const fn = functionNode(value) ?? (() => {
    if (!Node.isIdentifier(value) && !Node.isPropertyAccessExpression(value)) return
    const declaration = definition(value)
    if (!declaration) return
    if (Node.isVariableDeclaration(declaration)) { const init = declaration.getInitializer(); return init ? functionNode(unwrap(init)) : undefined }
    return functionNode(declaration)
  })()
  return !!fn && fn.getParameters().length === 4
}

/** Whether middleware mounted at `prefix` runs for `path`; undefined when either can't be read. */
export function applies(prefix: string | null | undefined, path: string | undefined): boolean | undefined {
  if (prefix === undefined || prefix === '/' || prefix === '') return true
  if (prefix === null || path === undefined) return
  const want = prefix.split('/').filter(Boolean)
  const have = path.split('/').filter(Boolean)
  if (have.length < want.length) return have.some(part => part === unreadPart) ? undefined : false
  for (const [i, part] of want.entries()) {
    if (have[i] === unreadPart) return
    if (part.startsWith(':') || have[i].startsWith(':')) continue
    if (part !== have[i]) return false
  }
  return true
}

export function handlerName(node: Node) {
  const value = unwrap(node)
  if (Node.isIdentifier(value)) return value.getText()
  if (Node.isPropertyAccessExpression(value)) return value.getName()
  if (Node.isFunctionExpression(value)) return value.getName()
}
