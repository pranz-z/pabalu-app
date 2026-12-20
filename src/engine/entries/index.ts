import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { Node, SyntaxKind, type Project, type SourceFile } from 'ts-morph'
import type { Link, NextEntryKind, Page, Trigger } from '../../shared/index.js'
import { location, virtualRoot } from '../project/compiler.js'
import { accessedKey, declarations, directive, functionNode, importSite, references, unwrap } from '../project/syntax.js'

export interface Entry {
  id: string
  name: string
  file: string
  line: number
  source: SourceFile
  roots: Node[]
  kind?: NextEntryKind
  site: Node
  method?: string
  route?: string
  triggers: Trigger[]
  /** React Native: the screens it opens, and the moves that couldn't be worked out. */
  opens?: Link[]
  unresolved?: Node[]
  /** An Express or Nest.js route: how its request runs. */
  server?: import('../server/routes.js').ServerRoute
}

const http = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
const appFile = /^(?:src\/)?app\/(?:(.*)\/)?(page|layout|route)\.(?:[cm]?[jt]s|[jt]sx)$/

/** An `app/` folder inside a workspace package of a monorepo, matched as if the package were the project. */
function workspaceApp(project: Project, file: string) {
  const fileSystem = project.getFileSystem()
  for (let at = file.indexOf('/') + 1; at > 0; at = file.indexOf('/', at) + 1) {
    if (fileSystem.fileExistsSync(virtualRoot + '/' + file.slice(0, at) + 'package.json')) {
      const matched = appFile.exec(file.slice(at))
      if (matched) return matched
    }
  }
}

function url(dirs = '') {
  return '/' + dirs.split('/').filter(item => item && !/^\([^)]*\)$/.test(item) && !item.startsWith('@')).join('/')
}

/** A type has no code to run, so exporting one doesn't make a feature. */
function typeOnly(source: SourceFile, name: string, roots: Node[]) {
  if (roots.length) return roots.every(node => Node.isInterfaceDeclaration(node) || Node.isTypeAliasDeclaration(node))
  return source.getExportDeclarations().some(declaration => declaration.getNamedExports().some(item =>
    (item.getAliasNode()?.getText() ?? item.getName()) === name && (declaration.isTypeOnly() || item.isTypeOnly())))
}

function symbolHash(nodes: Node[]) {
  return createHash('sha256').update(JSON.stringify(nodes.map(node => node.getText()))).digest('hex')
}

// Only trust receivers whose import or constructor identifies the registration API.
function registeredHandler(call: import('ts-morph').CallExpression) {
  const member = call.getExpression()
  if (!Node.isPropertyAccessExpression(member)) return
  const method = member.getName()
  if (method !== 'handle' && method !== 'registerTool') return
  const receiver = member.getExpression()
  const [name] = call.getArguments()
  if (!Node.isStringLiteral(name)) return
  if (method === 'handle') {
    const api = importSite(receiver)
    if (api?.module !== 'electron' || api.name !== 'ipcMain') return
  } else {
    const declaration = receiver.getSymbol()?.getDeclarations()[0]
    if (!declaration || !Node.isVariableDeclaration(declaration) ||
        declaration.getFirstAncestorByKind(SyntaxKind.VariableDeclarationList)?.getDeclarationKind() !== 'const') return
    const init = declaration.getInitializer()
    if (!init || !Node.isNewExpression(init)) return
    const api = importSite(init.getExpression())
    if (api?.name !== 'McpServer' || !['@modelcontextprotocol/server', '@modelcontextprotocol/sdk/server/mcp.js'].includes(api.module)) return
  }
  const handler = call.getArguments()[method === 'handle' ? 1 : 2]
  return { name: name.getLiteralText(), handler, method }
}

export function discoverEntries(project: Project) {
  const entries: Entry[] = []
  const pages: Page[] = []
  const symbolHashes: Record<string, string> = Object.create(null)
  const exportsByFile = new Map<SourceFile, Map<string, Entry>>()
  const byDeclaration = new Map<Node, Entry[]>()
  const sharedByDirectory = new Map<string, Entry[]>()

  function add(source: SourceFile, name: string, site: Node, roots: Node[], route?: string, method?: string, suffix = '') {
    const { file } = location(source)
    const line = site.getSourceFile() === source ? site.getStartLineNumber() : 1
    const id = file + '#' + name + suffix
    const entry = { id, name, file, line, site, roots, source, route, method, triggers: [] }
    entries.push(entry)
    for (const root of roots) byDeclaration.set(root, [...(byDeclaration.get(root) ?? []), entry])
    symbolHashes[id] = symbolHash(roots.length ? roots : [site])
    return entry
  }

  function nextEntry(source: SourceFile, file: string, route: string, name: string, kind: NextEntryKind,
    site: Node, roots: Node[], shared: boolean) {
    const suffix = kind === 'page-render' ? 'render' : kind === 'layout-render' ? 'layout' : 'metadata'
    const id = file + '#' + name + '@' + suffix
    const line = site.getSourceFile() === source ? site.getStartLineNumber() : 1
    const entry = { id, name: kind === 'page-render' ? 'render' : kind === 'layout-render' ? 'layout' : name,
      kind, route, file, line, site, source, roots, triggers: [] }
    // Framework lifecycle entries are separate from callable server actions.
    symbolHashes[id] = symbolHash(roots.length ? roots : [site])
    if (shared) {
      const directory = posix.dirname(file)
      const pending = sharedByDirectory.get(directory) ?? []
      pending.push(entry)
      sharedByDirectory.set(directory, pending)
    } else entries.push(entry)
  }

  for (const source of project.getSourceFiles()) {
    if (source.isDeclarationFile()) continue
    const { file } = location(source)
    const matched = appFile.exec(file) ?? workspaceApp(project, file)
    const app = matched?.[1]?.split('/').some(part => part.startsWith('_')) ? undefined : matched
    const resolved = source.getExportedDeclarations()
    if (app?.[2] === 'page' || app?.[2] === 'layout') {
      const shared = app[2] === 'layout'
      const route = url(app[1])
      const exported = source.getDefaultExportSymbol()
      const site = exported?.getDeclarations()[0]
      if (!shared) pages.push({ file, line: site?.getStartLineNumber() ?? 1, route, featureIds: [] })
      if (!directive(source, 'use client')) {
        if (site) nextEntry(source, file, route, 'default', shared ? 'layout-render' : 'page-render',
          site, resolved.get('default') ?? declarations(exported), shared)
        const name = 'generateMetadata'
        const metadata = source.getExportSymbols().find(symbol => symbol.getName() === name)
        const roots = resolved.get(name) ?? declarations(metadata)
        const declared = metadata?.getDeclarations().find(node => node.getSourceFile() === source)
        if ((declared || roots.length) && !typeOnly(source, name, roots)) {
          nextEntry(source, file, route, name, 'metadata', declared ?? source, roots, shared)
        }
      }
    }
    const server = directive(source)
    const exported = new Map<string, Entry>()
    exportsByFile.set(source, exported)
    for (const symbol of source.getExportSymbols()) {
      const name = symbol.getName()
      if (name === '__export') continue
      const roots = resolved.get(name) ?? declarations(symbol)
      const site = symbol.getDeclarations().find(item => item.getSourceFile() === source) ??
        source.getExportDeclarations().find(item => item.getModuleSpecifierSourceFile() === roots[0]?.getSourceFile()) ?? source
      if (roots.length) symbolHashes[file + '#' + name] = symbolHash(roots)
      const route = app?.[2] === 'route' && http.has(name) ? url(app[1]) : undefined
      if ((server || route) && !typeOnly(source, name, roots)) exported.set(name, add(source, name, site, roots, route, route ? name : undefined))
    }
    for (const [name, roots] of resolved) {
      if (roots.length) symbolHashes[file + '#' + name] = symbolHash(roots)
      const route = app?.[2] === 'route' && http.has(name) ? url(app[1]) : undefined
      if (!exported.has(name) && (server || route) && !typeOnly(source, name, roots)) {
        const site = source.getExportDeclarations().find(item => item.getModuleSpecifierSourceFile() === roots[0]?.getSourceFile()) ?? roots[0] ?? source
        exported.set(name, add(source, name, site, roots, route, route ? name : undefined))
      }
    }
    if (server || app?.[2] === 'route') {
      for (const declaration of source.getExportDeclarations()) {
        if (declaration.isTypeOnly() || !declaration.getModuleSpecifier() || declaration.getNamedExports().length ||
            declaration.getNamespaceExport() || declaration.getModuleSpecifierSourceFile()) continue
        add(source, '*', declaration, [], undefined, undefined, '@' + declaration.getStartLineNumber())
      }
    }
    source.forEachDescendant(node => {
      if (Node.isCallExpression(node)) {
        const registration = registeredHandler(node)
        if (registration) {
          const { name, handler, method } = registration
          add(source, name, node, handler ? [handler] : [], undefined, undefined, '@' + method + ':' + node.getStart())
        }
      }
      const fn = functionNode(node)
      if (fn) {
        const body = fn.getBody()
        if (!body || !directive(body)) return
        if (byDeclaration.has(fn) || byDeclaration.has(fn.getParent())) return
        const parent = fn.getParent()
        const name = ('getName' in fn ? fn.getName() : undefined) ??
          (Node.isVariableDeclaration(parent) ? parent.getName() : 'inline')
        const suffix = entries.some(entry => entry.id === file + '#' + name) ? '@' + fn.getStart() : ''
        const entry = add(source, name, fn, [fn], undefined, undefined, suffix)
        if (Node.isVariableDeclaration(parent)) byDeclaration.set(parent, [entry])
      }
      if (Node.isFunctionDeclaration(node) || Node.isClassDeclaration(node) || Node.isVariableDeclaration(node)) {
        const name = node.getName()
        if (name && !symbolHashes[file + '#' + name]) symbolHashes[file + '#' + name] = symbolHash([node])
      }
    })
  }

  function targets(node: Node, source: SourceFile, seen = new Set<Node>()): Entry[] {
    node = unwrap(node)
    if (seen.has(node) || seen.size > 30) return []
    seen.add(node)
    if (Node.isCallExpression(node)) {
      const callee = node.getExpression()
      if (Node.isPropertyAccessExpression(callee) && callee.getName() === 'bind') return targets(callee.getExpression(),source,seen)
    }
    if ((Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node)) &&
        ['call','apply'].includes(accessedKey(node) ?? '')) return targets(node.getExpression(),source,seen)
    const imported = importSite(node)
    if (imported?.source) {
      const match = exportsByFile.get(imported.source)?.get(imported.name)
      if (match) return [match]
    }
    const direct = byDeclaration.get(node)
    if (direct) return direct
    return references(node).flatMap(decl => {
      const match = byDeclaration.get(decl)?.filter(entry => entry.source === (imported?.source ?? source))
      if (match?.length) return match
      if (Node.isVariableDeclaration(decl) && decl.getInitializer()) return targets(decl.getInitializerOrThrow(), source, seen)
      return []
    })
  }

  const triggerSites = new Map<Entry, Map<Node, Set<Trigger['kind']>>>()
  function trigger(entry: Entry, node: Node, kind: Trigger['kind']) {
    let sites = triggerSites.get(entry)
    if (!sites) triggerSites.set(entry, sites = new Map())
    let kinds = sites.get(node)
    if (!kinds) sites.set(node,kinds = new Set())
    if (kinds.has(kind)) return
    kinds.add(kind)
    const parent = Node.isJsxAttribute(node) ? node.getParent().getParent() : undefined
    const element = parent && Node.isJsxOpeningElement(parent) ? parent.getParent() : undefined
    const label = element && Node.isJsxElement(element) ? submitLabel(element, kind) : undefined
    entry.triggers.push({ ...location(node), kind, ...(label && { label }) })
  }

  function handlerTargets(expression: Node, source: SourceFile) {
    const pending = [expression]
    const seen = new Set<Node>()
    const found = new Set<Entry>()
    while (pending.length && seen.size < 120) {
      const node = unwrap(pending.pop()!)
      if (seen.has(node)) continue
      seen.add(node)
      const matched = targets(node,source)
      if (matched.length) {
        for (const entry of matched) found.add(entry)
        continue
      }
      if (Node.isCallExpression(node)) pending.push(node.getExpression())
      if (Node.isIdentifier(node)) {
        for (const declaration of references(node)) {
          const fn = functionNode(declaration)
          const body = fn?.getBody()
          if (body) pending.push(body)
          if (Node.isVariableDeclaration(declaration) && declaration.getInitializer()) pending.push(declaration.getInitializerOrThrow())
        }
      }
      node.forEachChild(child => {
        if (!Node.isTypeNode(child)) pending.push(child)
      })
    }
    return found
  }

  for (const source of project.getSourceFiles()) {
    if (source.isDeclarationFile()) continue
    source.forEachDescendant(node => {
      if (Node.isJsxAttribute(node)) {
        const name = node.getNameNode().getText()
        if (name !== 'action' && name !== 'formAction' && !/^on[A-Z]/.test(name)) return
        const init = node.getInitializer()
        const expr = init && Node.isJsxExpression(init) ? init.getExpression() : undefined
        if (!expr) return
        const kind = name === 'action' || name === 'formAction' ? name : 'event'
        for (const entry of handlerTargets(expr, source)) trigger(entry, node, kind)
      }
      if (!Node.isCallExpression(node)) return
      const target = node.getExpression()
      for (const entry of targets(target, source)) trigger(entry, node, 'call')
      if (target.getText() !== 'fetch' || references(target).some(decl => decl.getSourceFile().getFilePath().startsWith('/project/'))) return
      const [endpoint, options] = node.getArguments()
      if (!endpoint || (!Node.isStringLiteral(endpoint) && !Node.isNoSubstitutionTemplateLiteral(endpoint))) return
      const path = endpoint.getLiteralText().split(/[?#]/, 1)[0].replace(/\/$/, '') || '/'
      if (path !== '/api' && !path.startsWith('/api/')) return
      let method = 'GET'
      if (options) {
        if (!Node.isObjectLiteralExpression(options)) return
        const property = options.getProperty('method')
        if (property && Node.isPropertyAssignment(property)) {
          const value = property.getInitializer()
          if (!value || !Node.isStringLiteral(value)) return
          method = value.getLiteralText().toUpperCase()
        }
      }
      for (const entry of entries) {
        if (entry.method === method && entry.route && matchesRoute(entry.route, path)) trigger(entry, node, 'fetch')
      }
    })
  }
  const usedLayouts = new Set<Entry>()
  for (const page of pages) {
    page.featureIds = entries.filter(entry => entry.triggers.some(trigger => trigger.file === page.file) || entry.file === page.file)
      .map(entry => entry.id)
    // Walk file ancestry so route groups with the same URL scope keep distinct layouts.
    for (let directory = posix.dirname(page.file); directory !== '.'; directory = posix.dirname(directory)) {
      for (const entry of sharedByDirectory.get(directory) ?? []) {
        usedLayouts.add(entry)
        page.featureIds.push(entry.id)
      }
    }
  }
  entries.push(...usedLayouts)
  return { entries, pages, symbolHashes }
}

function submitLabel(element: import('ts-morph').JsxElement, kind: Trigger['kind']) {
  const tag = element.getOpeningElement()
  let button = kind === 'formAction' && tag.getTagNameNode().getText() === 'button' ? element : undefined
  if (kind === 'action' && tag.getTagNameNode().getText() === 'form') {
    const controls = element.getJsxChildren().filter(child => !Node.isJsxText(child))
    const candidates = controls.filter(Node.isJsxElement).filter(child => {
      const opening = child.getOpeningElement()
      return opening.getTagNameNode().getText() === 'button' && !opening.getAttribute('formAction') && !opening.getAttribute('type')
        && !opening.getAttributes().some(Node.isJsxSpreadAttribute)
    })
    if (candidates.length === 1) button = candidates[0]
  }
  const children = button?.getJsxChildren()
  if (children?.length && children.every(Node.isJsxText)) {
    return children.map(child => child.getText()).join('').replace(/\s+/g, ' ').trim().slice(0, 100) || undefined
  }
}

function matchesRoute(route: string, path: string) {
  const parts = path.split('/')
  const segments = route.split('/')
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]
    if (segment.startsWith('[[...')) return true
    if (segment.startsWith('[...')) return index < parts.length
    if (index >= parts.length || (!segment.startsWith('[') && segment !== parts[index])) return false
  }
  return parts.length === segments.length
}
