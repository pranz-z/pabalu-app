import { createHash } from 'node:crypto'
import type { ClassDeclaration, MethodDeclaration, Node } from 'ts-morph'
import type { CauseCode } from '../../shared/causes.js'
import type { Entry } from '../entries/index.js'
import { location } from '../project/compiler.js'

/** Something about a route Pabalu couldn't read, reported as an unknown on that route. */
export interface RouteNote { node: Node; cause: CauseCode; reason: string }

/** How a server route runs: Express middleware then handler, or a method on a Nest controller. */
export type ServerRoute =
  | { framework: 'trpc'; chain: Node[]; notes: RouteNote[]; /** The function that makes the context, when `initTRPC.context<typeof fn>()` names it. */ context?: Node }
  | { framework: 'express' | 'fastify' | 'koa'; chain: Node[]; notes: RouteNote[]; /** Koa `router.param` handlers: they take the parameter first. */ params?: ReadonlySet<Node> }
  | { framework: 'nest'; controller: ClassDeclaration; method: MethodDeclaration; notes: RouteNote[] }

export function joinPath(...parts: string[]) {
  const joined = parts.join('/').replace(/\/+/g, '/').replace(/(.)\/$/, '$1')
  return joined.startsWith('/') ? joined : '/' + joined
}

interface Made { site: Node; method: string; route: string; name?: string; roots: Node[]; notes: RouteNote[] }
type Chained = { framework: 'express' | 'fastify' | 'koa' | 'trpc'; chain: Node[]; params?: ReadonlySet<Node>; context?: Node }

export function routeEntry(made: Made & (Chained | { framework: 'nest'; controller: ClassDeclaration; methodNode: MethodDeclaration }), ids: Set<string>, symbolHashes: Record<string, string>): Entry {
  const { site, method, route, roots, notes } = made
  const source = site.getSourceFile()
  const { file, line } = location(site)
  let id = file + '#' + method + ' ' + route + '@' + line
  for (let n = 2; ids.has(id); n++) id = file + '#' + method + ' ' + route + '@' + line + ':' + n
  ids.add(id)
  symbolHashes[id] = createHash('sha256').update(JSON.stringify(roots.map(root => root.getText()))).digest('hex')
  const server: ServerRoute = made.framework !== 'nest'
    ? { framework: made.framework, chain: made.chain, notes, ...(made.params ? { params: made.params } : {}), ...(made.context ? { context: made.context } : {}) }
    : { framework: 'nest', controller: made.controller, method: made.methodNode, notes }
  return { id, name: made.name ?? method, file, line, site, source, roots, route, method, triggers: [], server }
}
