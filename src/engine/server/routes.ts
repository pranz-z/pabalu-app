import { createHash } from 'node:crypto'
import type { ClassDeclaration, MethodDeclaration, Node } from 'ts-morph'
import type { CauseCode } from '../../shared/causes.js'
import type { Entry } from '../entries/index.js'
import { location } from '../project/compiler.js'

/** Something about a route Pabalu couldn't read, reported as an unknown on that route. */
export interface RouteNote { node: Node; cause: CauseCode; reason: string }

/** How a server route runs: Express middleware then handler, or a method on a Nest controller. */
export type ServerRoute =
  | { framework: 'express'; chain: Node[]; notes: RouteNote[] }
  | { framework: 'nest'; controller: ClassDeclaration; method: MethodDeclaration; notes: RouteNote[] }

export function joinPath(...parts: string[]) {
  const joined = parts.join('/').replace(/\/+/g, '/').replace(/(.)\/$/, '$1')
  return joined.startsWith('/') ? joined : '/' + joined
}

interface Made { site: Node; method: string; route: string; name?: string; roots: Node[]; notes: RouteNote[] }

export function routeEntry(made: Made & ({ framework: 'express'; chain: Node[] } | { framework: 'nest'; controller: ClassDeclaration; methodNode: MethodDeclaration }), ids: Set<string>, symbolHashes: Record<string, string>): Entry {
  const { site, method, route, roots, notes } = made
  const source = site.getSourceFile()
  const { file, line } = location(site)
  let id = file + '#' + method + ' ' + route + '@' + line
  for (let n = 2; ids.has(id); n++) id = file + '#' + method + ' ' + route + '@' + line + ':' + n
  ids.add(id)
  symbolHashes[id] = createHash('sha256').update(JSON.stringify(roots.map(root => root.getText()))).digest('hex')
  const server: ServerRoute = made.framework === 'express'
    ? { framework: 'express', chain: made.chain, notes }
    : { framework: 'nest', controller: made.controller, method: made.methodNode, notes }
  return { id, name: made.name ?? method, file, line, site, source, roots, route, method, triggers: [], server }
}
