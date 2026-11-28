import { posix } from 'node:path'
import { Node, type Project } from 'ts-morph'
import { location } from '../project/compiler.js'
import { importSite, references, unwrap } from '../project/syntax.js'
import type { Diagnostic } from '../../shared/index.js'

export const core = /^drizzle-orm\/(pg|mysql|sqlite)-core$/
export function literal(node?: Node) {
  if (node && (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node))) return node.getLiteralText()
}
export function constant(node?: Node, seen = new Set<Node>()): Node | undefined {
  if (!node) return
  node = unwrap(node)
  if (!Node.isIdentifier(node)) return node
  if (seen.has(node) || seen.size >= 25) return
  seen.add(node)
  const decl = references(node).find(Node.isVariableDeclaration)
  if (decl?.getVariableStatement()?.getDeclarationKind() === 'const') return constant(decl.getInitializer(), seen)
}
export function option(node: Node | undefined, name: string) {
  if (!node || !Node.isObjectLiteralExpression(node)) return
  const prop = node.getProperty(name)
  return prop && Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined
}
export function drizzleConfig(project: Project, diagnostics: Diagnostic[]): {
  dialect?: 'postgresql' | 'mysql' | 'sqlite' | 'turso'
  evidence?: ReturnType<typeof location>
  matches?: (file: string) => boolean
} {
  const sources = project.getSourceFiles().filter(s => /^drizzle\.config\.(ts|js|mjs|cjs)$/.test(location(s).file))
  if (!sources.length) return {}
  const source = sources[0]
  let expr: Node | undefined = source.getExportAssignments()[0]?.getExpression()
  if (!expr) for (const statement of source.getStatements()) {
    if (!Node.isExpressionStatement(statement)) continue
    const e = statement.getExpression()
    if (Node.isBinaryExpression(e) && e.getOperatorToken().getText() === '=' && e.getLeft().getText() === 'module.exports') expr = e.getRight()
  }
  expr = constant(expr)
  if (expr && Node.isCallExpression(expr) && importSite(expr.getExpression())?.module === 'drizzle-kit' && importSite(expr.getExpression())?.name === 'defineConfig') expr = constant(expr.getArguments()[0])
  const schema = option(expr,'schema'), dialectNode = option(expr,'dialect'), name = literal(dialectNode)
  const dialect: ReturnType<typeof drizzleConfig>['dialect'] = name === 'postgresql' || name === 'mysql' || name === 'sqlite' || name === 'turso' ? name : undefined
  const result = { dialect, evidence: dialectNode && location(dialectNode) }
  if (sources.length !== 1 || !expr || !Node.isObjectLiteralExpression(expr) || expr.getProperties().some(Node.isSpreadAssignment)) {
    diagnostics.push({ ...location(source), message:'Cannot resolve the Drizzle config. Looking for schema imports.' })
    return {}
  }
  if (!schema) return result
  const paths = (Node.isArrayLiteralExpression(schema) ? schema.getElements() : [schema]).map(n => literal(n))
  if (!paths.every((p): p is string => !!p && !/^(?:[a-z]:|\/)/i.test(p) && !p.split(/[\\/]/).includes('..'))) {
    diagnostics.push({ ...location(schema), message:'Cannot resolve the Drizzle schema path. Looking for schema imports.' })
    return result
  }
  return { ...result, matches: (file: string) => paths.some(p => {
    const pattern = posix.normalize(p.replaceAll('\\','/')).replace(/\/$/,'')
    return pattern === '.' || file.startsWith(pattern + '/') || posix.matchesGlob(file,pattern)
  }) }
}
