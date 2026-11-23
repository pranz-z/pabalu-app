import { Node, type Project } from 'ts-morph'
import { functionNode, importSite, references, unwrap } from './syntax.js'

const factories: Record<string, ReadonlySet<string>> = {
  '@supabase/supabase-js': new Set(['createClient', 'SupabaseClient']),
  '@supabase/ssr': new Set(['createServerClient', 'createBrowserClient']),
}
const helpers: Record<string, ReadonlySet<string>> = {
  '@supabase/supabase-js': new Set(['PostgrestError', 'AuthError', 'AuthApiError', 'AuthRetryableFetchError', 'isAuthError', 'isAuthApiError']),
  '@supabase/ssr': new Set(['parseCookieHeader', 'serializeCookieHeader']),
}

export const supabaseModule = (module: string) => Object.hasOwn(factories, module)

export function factoryExport(module: string | undefined, name: string | undefined) {
  return !!module && !!name && supabaseModule(module) && factories[module].has(name)
}

/** Exports that are either read by the engine or can't touch data. The rest stay unknown. */
export function readableExport(module: string, name: string | undefined) {
  return factoryExport(module, name) || (!!name && supabaseModule(module) && helpers[module].has(name))
}

export function usesSupabase(project: Project) {
  return project.getSourceFiles().some(source =>
    source.getImportDeclarations().some(item => supabaseModule(item.getModuleSpecifierValue())) ||
    source.getExportDeclarations().some(item => supabaseModule(item.getModuleSpecifierValue() ?? '')))
}

/** The package export behind `export { x } from 'package'`. */
export function exportedFactory(node: Node) {
  if (!Node.isExportSpecifier(node)) return
  const module = node.getExportDeclaration().getModuleSpecifierValue()
  return module && factoryExport(module, node.getName()) ? { module, name: node.getName() } : undefined
}

/** An imported factory, directly or through local re-exports, whose symbol resolves to nothing without node_modules. */
export function importedFactory(node: Node, isFactory: (module: string, name: string) => unknown = factoryExport) {
  let imported = importSite(node)
  for (let hops = 0; imported && hops < 10; hops++) {
    if (isFactory(imported.module, imported.name)) return { module: imported.module, name: imported.name }
    const { source, name } = imported
    const next = source?.getExportDeclarations().flatMap(declaration => declaration.getNamedExports())
      .find(item => (item.getAliasNode()?.getText() ?? item.getName()) === name)
    const from = next?.getExportDeclaration()
    const module = from?.getModuleSpecifierValue()
    if (!next || !from || !module) return
    imported = { module, name: next.getName(), source: from.getModuleSpecifierSourceFile() }
  }
}

export function factoryReference(node: Node, seen = new Set<Node>()): boolean {
  node = unwrap(node)
  if (seen.has(node) || seen.size >= 20) return false
  seen.add(node)
  if (exportedFactory(node)) return true
  if (importedFactory(node)) return true
  return references(node).some(declaration => {
    const init = Node.isVariableDeclaration(declaration) ? declaration.getInitializer() : undefined
    return init ? factoryReference(init, seen) : !!exportedFactory(declaration)
  })
}

/** A parameter typed as a client, either by name or as what a client-making function returns. */
export function annotatedClient(node: Node): boolean {
  if (!Node.isParameterDeclaration(node) && !Node.isVariableDeclaration(node)) return false
  const seen = new Set<Node>()
  function client(type: Node | undefined): boolean {
    if (!type || seen.has(type) || seen.size >= 30) return false
    seen.add(type)
    if (Node.isTypeQuery(type)) {
      return references(type.getExprName()).some(declaration => {
        const body = functionNode(declaration)?.getBody() ?? (Node.isVariableDeclaration(declaration) ? declaration.getInitializer() : undefined)
        return !!body?.forEachDescendant(item =>
          (Node.isCallExpression(item) || Node.isNewExpression(item)) && factoryReference(item.getExpression()) ? true : undefined)
      })
    }
    if (!Node.isTypeReference(type)) return false
    const name = type.getTypeName()
    const imported = importSite(name)
    if (imported?.name === 'SupabaseClient' && supabaseModule(imported.module)) return true
    if (/^(?:Awaited|ReturnType)$/.test(name.getText())) return client(type.getTypeArguments()[0])
    return references(name).some(declaration => Node.isTypeAliasDeclaration(declaration) && client(declaration.getTypeNode()))
  }
  return client(node.getTypeNode())
}
