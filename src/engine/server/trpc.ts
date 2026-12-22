import { Node, SyntaxKind, type CallExpression, type Project } from 'ts-morph'
import { definition, staticKey, unwrap } from '../project/syntax.js'
import { routeEntry, type RouteNote } from './routes.js'
import { originOf, serverSources } from './resolve.js'
import type { Entry } from '../entries/index.js'

const cause = 'trpc.route' as const
type Kind = 'procedure' | 'router' | 'merge' | 'middleware'
const members: Record<string, Kind> = { procedure: 'procedure', router: 'router', createRouter: 'router', mergeRouters: 'merge', middleware: 'middleware' }
const builders = new Set(['use', 'input', 'output', 'meta', 'concat', 'unstable_concat', 'experimental_caller'])
const terminals: Record<string, string> = { query: 'GET', mutation: 'POST', subscription: 'SUBSCRIBE' }

interface Prim { kind: Kind; t: CallExpression | undefined }
interface Procedure { kind: 'procedure'; key: string; method: string; call: CallExpression; middleware: Node[]; resolver: Node; t: CallExpression | undefined }
interface Nested { kind: 'router'; key?: string; def: Def }
type Item = Procedure | Nested
/** A router: its members, and what in it Pabalu couldn't read (reported on every procedure under it). */
interface Def { node: Node; items: Item[]; notes: RouteNote[] }

/**
 * tRPC routers: `initTRPC.create()`, then `t.router({ … })`, `t.mergeRouters(…)` and
 * `t.procedure.use(…).input(…).query(fn)`. Each procedure is a feature: a query is GET, a mutation POST,
 * a subscription SUBSCRIBE; its route is the dotted path from the root router (`user.byId`).
 * Middleware added with `.use` runs before the resolver.
 */
export function discoverTrpc(project: Project, symbolHashes: Record<string, string>): Entry[] {
  const sources = serverSources(project)
  const creates = new Map<Node, CallExpression | undefined>()

  /** The `initTRPC…create()` call a value comes from. */
  function creator(node: Node, depth = 0): CallExpression | undefined {
    if (depth > 8) return
    node = unwrap(node)
    if (creates.has(node)) return creates.get(node)
    creates.set(node, undefined)
    let found: CallExpression | undefined
    if (Node.isCallExpression(node)) {
      let receiver: Node = node
      let create = false
      while (Node.isCallExpression(receiver)) {
        const callee = unwrap(receiver.getExpression())
        if (!Node.isPropertyAccessExpression(callee)) break
        if (callee.getName() === 'create') create = true
        receiver = unwrap(callee.getExpression())
      }
      const origin = create ? originOf(receiver) : undefined
      if (origin?.module === '@trpc/server' && origin.name === 'initTRPC') found = node
    } else if (Node.isIdentifier(node) || Node.isPropertyAccessExpression(node)) {
      const declaration = definition(node)
      if (declaration && Node.isVariableDeclaration(declaration) && declaration.getInitializer()) found = creator(declaration.getInitializerOrThrow(), depth + 1)
    }
    creates.set(node, found)
    return found
  }

  /** `t.procedure`, `t.router`, `t.mergeRouters`, `t.middleware`, or a name bound to one of them (`const { router } = t`). */
  function primitive(node: Node, depth = 0): Prim | undefined {
    if (depth > 8) return
    node = unwrap(node)
    if (Node.isPropertyAccessExpression(node)) {
      const kind = members[node.getName()]
      const t = kind && creator(node.getExpression())
      if (t) return { kind, t }
    }
    if (!Node.isIdentifier(node) && !Node.isPropertyAccessExpression(node)) return
    const origin = originOf(node)
    if (origin?.module === '@trpc/server' && origin.name === 'mergeRouters') return { kind: 'merge', t: undefined }
    const declaration = definition(node)
    if (!declaration) return
    if (Node.isVariableDeclaration(declaration) && Node.isIdentifier(declaration.getNameNode()) && declaration.getInitializer()) return primitive(declaration.getInitializerOrThrow(), depth + 1)
    if (Node.isBindingElement(declaration)) {
      const owner = declaration.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getInitializer()
      const kind = members[declaration.getPropertyNameNode()?.getText() ?? declaration.getName()]
      const t = kind && owner ? creator(owner) : undefined
      if (kind && t) return { kind, t }
    }
  }

  /** The expression a name stands for, through `const` bindings, imports and object properties. */
  function expand(node: Node, depth = 0): Node {
    node = unwrap(node)
    if (depth > 8 || !(Node.isIdentifier(node) || Node.isPropertyAccessExpression(node))) return node
    // `{ users }`: the name is the property's own symbol, so ask for the value it stands for.
    const parent = node.getParent()
    const value = Node.isShorthandPropertyAssignment(parent) ? parent.getValueSymbol() : undefined
    const declaration = value ? (value.isAlias() ? value.getAliasedSymbol() : value)?.getDeclarations()[0] : definition(node)
    if (declaration && Node.isVariableDeclaration(declaration) && Node.isIdentifier(declaration.getNameNode()) && declaration.getInitializer()) return expand(declaration.getInitializerOrThrow(), depth + 1)
    if (declaration && Node.isPropertyAssignment(declaration) && declaration.getInitializer()) return expand(declaration.getInitializerOrThrow(), depth + 1)
    return node
  }

  /** What `.use(…)` runs: the function inside `t.middleware(fn)`, or the argument itself. */
  function middlewareOf(argument: Node): Node {
    const value = expand(argument)
    if (Node.isCallExpression(value) && primitive(value.getExpression())?.kind === 'middleware' && value.getArguments()[0]) return value.getArguments()[0]
    return unwrap(argument)
  }

  /** A procedure builder (`t.procedure`, a name for one, or one with `.use(…)` / `.input(…)` after it): its middleware, in order. */
  function builder(node: Node, depth = 0): { middleware: Node[]; t: CallExpression | undefined } | undefined {
    if (depth > 12) return
    const base = primitive(node)
    if (base?.kind === 'procedure') return { middleware: [], t: base.t }
    const value = expand(node)
    if (!Node.isCallExpression(value)) return
    const callee = unwrap(value.getExpression())
    if (!Node.isPropertyAccessExpression(callee) || !builders.has(callee.getName())) return
    const inner = builder(callee.getExpression(), depth + 1)
    if (!inner) return
    const name = callee.getName()
    const [first] = value.getArguments()
    if (name === 'use' && first) return { ...inner, middleware: [...inner.middleware, middlewareOf(first)] }
    if ((name === 'concat' || name === 'unstable_concat') && first) {
      const other = builder(first, depth + 1)
      return other ? { ...inner, middleware: [...inner.middleware, ...other.middleware] } : inner
    }
    return inner
  }

  function terminal(node: Node, key: string): Procedure | undefined {
    const value = expand(node)
    if (!Node.isCallExpression(value)) return
    const callee = unwrap(value.getExpression())
    if (!Node.isPropertyAccessExpression(callee) || !terminals[callee.getName()]) return
    const chain = builder(callee.getExpression())
    const [resolver] = value.getArguments()
    if (!chain || !resolver) return
    return { kind: 'procedure', key, method: terminals[callee.getName()], call: value, middleware: chain.middleware, resolver, t: chain.t }
  }

  const defs = new Map<Node, Def>()
  const embedded = new Set<Def>()
  function routerOf(node: Node, depth = 0): Def | undefined {
    if (depth > 12) return
    const value = expand(node)
    const known = defs.get(value)
    if (known) return known
    let record: Node | undefined
    const merged: Node[] = []
    if (Node.isObjectLiteralExpression(value)) record = value
    else if (Node.isCallExpression(value)) {
      const kind = primitive(value.getExpression())?.kind
      if (kind === 'router') record = value.getArguments()[0] && unwrap(value.getArguments()[0])
      else if (kind === 'merge') merged.push(...value.getArguments())
      else return
    } else return
    const def: Def = { node: value, items: [], notes: [] }
    defs.set(value, def)
    for (const argument of merged) {
      if (Node.isSpreadElement(argument)) { def.notes.push({ node: argument, cause, reason: 'Routers merged by a spread that Pabalu can\'t list' }); continue }
      const child = routerOf(argument, depth + 1)
      if (child) { embedded.add(child); def.items.push({ kind: 'router', def: child }) }
      else def.notes.push({ node: argument, cause, reason: 'A merged router Pabalu can\'t read' })
    }
    if (record) {
      if (!Node.isObjectLiteralExpression(record)) def.notes.push({ node: record, cause, reason: 'Router procedures Pabalu can\'t list' })
      else for (const property of record.getProperties()) {
        if (Node.isSpreadAssignment(property)) { def.notes.push({ node: property, cause, reason: 'Spread procedures Pabalu can\'t list' }); continue }
        const key = Node.isPropertyAssignment(property) || Node.isShorthandPropertyAssignment(property) ? staticKey(property.getNameNode()) : undefined
        if (key === undefined) { def.notes.push({ node: property, cause, reason: 'A procedure name Pabalu can\'t read' }); continue }
        const target = Node.isPropertyAssignment(property) ? property.getInitializer() : Node.isShorthandPropertyAssignment(property) ? property.getNameNode() : undefined
        const found = target && terminal(target, key)
        if (found) { def.items.push(found); continue }
        const child = target && routerOf(target, depth + 1)
        if (child) { embedded.add(child); def.items.push({ kind: 'router', key, def: child }) }
        else def.notes.push({ node: target ?? property, cause, reason: 'A procedure Pabalu can\'t read' })
      }
    }
    return def
  }

  for (const source of sources) {
    source.forEachDescendant(node => {
      if (Node.isCallExpression(node) && ['router', 'merge'].includes(primitive(node.getExpression())?.kind ?? '')) routerOf(node)
    })
  }
  if (!defs.size) return []

  interface Flat { path: string; procedure: Procedure; notes: RouteNote[] }
  function flatten(def: Def, prefix: string, seen: Set<Def>): Flat[] {
    if (seen.has(def)) return []
    const next = new Set([...seen, def])
    return def.items.flatMap((item): Flat[] => {
      const path = item.kind === 'router' && item.key === undefined ? prefix : prefix ? prefix + '.' + item.key : item.key!
      if (item.kind === 'procedure') return [{ path, procedure: item, notes: def.notes }]
      return flatten(item.def, path, next).map(flat => ({ ...flat, notes: [...flat.notes, ...def.notes] }))
    })
  }

  const entries: Entry[] = []
  const ids = new Set<string>()
  for (const def of defs.values()) {
    if (embedded.has(def)) continue
    for (const { path, procedure, notes } of flatten(def, '', new Set())) {
      const chain = [...procedure.middleware, procedure.resolver]
      entries.push(routeEntry({
        site: procedure.call, method: procedure.method, route: path, name: path, chain, roots: chain,
        notes, framework: 'trpc', context: contextOf(procedure.t),
      }, ids, symbolHashes))
    }
  }
  return entries
}

/** The function behind `initTRPC.context<typeof createContext>()`, or behind a type alias that names it. */
function contextOf(create: CallExpression | undefined): Node | undefined {
  let receiver: Node | undefined = create
  while (receiver && Node.isCallExpression(receiver)) {
    const callee = unwrap(receiver.getExpression())
    if (!Node.isPropertyAccessExpression(callee)) return
    if (callee.getName() === 'context') {
      const [type] = receiver.getTypeArguments()
      return type && queried(type)
    }
    receiver = unwrap(callee.getExpression())
  }
}

function queried(type: Node, depth = 0): Node | undefined {
  if (depth > 3) return
  const query = Node.isTypeQuery(type) ? type : type.getFirstDescendant(Node.isTypeQuery)
  if (query) return query.getExprName()
  if (Node.isTypeReference(type)) {
    const alias = definition(type.getTypeName())
    const aliased = alias && Node.isTypeAliasDeclaration(alias) ? alias.getTypeNode() : undefined
    return aliased && queried(aliased, depth + 1)
  }
}
