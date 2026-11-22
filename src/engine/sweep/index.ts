import { Node, SyntaxKind, type Project } from 'ts-morph'
import type { Entry } from '../entries/index.js'
import { modulePaths, virtualRoot } from '../project/compiler.js'
import { accessedKey, bindingSource, functionNode, importSite, references } from '../project/syntax.js'
import { authReference, authSections, buildOrigins, isAuthFactory } from './origins.js'

export interface Coverage {
  covered: ReadonlySet<Node>
  unreachable: ReadonlySet<Node>
}

export function createSweep(project: Project, generated: ReadonlySet<string>) {
  const origins = buildOrigins(project, generated)
  function scan(entry: Entry, coverage: Coverage, report: (node: Node, reason: string) => void) {
    const visited = new Set<Node>()
    const eagerVisited = new Set<Node>()
    const pending: { node: Node; eager: boolean }[] = entry.roots.map(node => ({node,eager:false}))

    while (pending.length) {
      const {node,eager} = pending.pop()!
      const marked = eager ? eagerVisited : visited
      if (marked.has(node) || coverage.unreachable.has(node)) continue
      if (visited.size + eagerVisited.size >= 30_000) {
        report(entry.site, 'Safety sweep reached its reference limit and may reach additional Prisma effects')
        break
      }
      marked.add(node)
      const push = (value: Node, onlyEager = eager) => pending.push({ node:value, eager:onlyEager })
      if (eager && functionNode(node)) continue
      const property = Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node)
      const reference = property || Node.isIdentifier(node)
      const scope = reference ? authReference(node) : undefined
      if (scope?.config) {
        for (const section of authSections(scope.config, new Set(['callbacks','events']))) push(section)
        if (scope.key === 'signIn' || scope.key === 'handlers') {
          const providers = authSections(scope.config, new Set(['providers']))
          if (providers.some(provider => origins.reachesThroughCallback(provider, coverage.unreachable))) {
            report(node, 'NextAuth ' + scope.key + ' may reach an effect in authorize')
          }
          for (const provider of providers) push(provider)
        }
      } else if (reference) {
        for (const decl of references(node)) {
          if (decl.getSourceFile().getFilePath().startsWith(virtualRoot + '/')) push(decl)
        }
      }
      if (reference) for (const member of origins.memberDeclarations(node)) push(member)
      const binding = bindingSource(node)
      if (binding) push(binding.owner)
      for (const assignment of origins.assignments.get(node) ?? []) push(assignment)

      if (Node.isCallExpression(node) || Node.isNewExpression(node) || Node.isTaggedTemplateExpression(node)) {
        const tag = Node.isTaggedTemplateExpression(node)
        const target = tag ? node.getTag() : node.getExpression()
        const args = tag ? [node.getTemplate()] : node.getArguments()
        if (target.getKind() === SyntaxKind.ImportKeyword) {
          const module = args[0]
          if (module && Node.isStringLiteral(module)) {
            for (const path of modulePaths(node, module.getLiteralText())) {
              const source = project.getSourceFile(path) ??
                ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '/index.ts', '/index.js'].map(ext =>
                  project.getSourceFile(path.replace(/\.[cm]?js$/, '') + ext)).find(Boolean)
              if (source) push(source, false)
            }
          }
        }
        if (isAuthFactory(target)) {
          push(target)
          for (const arg of args) push(arg, true)
          continue
        }
        if (!coverage.covered.has(node)) {
          if (origins.capability(target) || args.some(arg => origins.capability(arg, true))) {
            report(node, 'Reference sweep may reach a Prisma effect or pass a Prisma client')
          } else if (!eager && args.some(arg => origins.reachesThroughCallback(arg, coverage.unreachable))) {
            report(node, 'Escaped callback may reach a Prisma effect')
          }
        }
      }

      if (property && !coverage.covered.has(node) && origins.capability(node.getExpression())) {
        const parent = node.getParent()
        const partOfCall = (Node.isCallExpression(parent) && parent.getExpression() === node) ||
          (Node.isTaggedTemplateExpression(parent) && parent.getTag() === node)
        const partOfAccess = (Node.isPropertyAccessExpression(parent) || Node.isElementAccessExpression(parent)) && parent.getExpression() === node
        if (!partOfCall && !partOfAccess) report(node, 'Reference sweep may reach an untracked Prisma client access')
      }
      const receiver = property ? node.getExpression() : undefined
      const namespace = receiver && importSite(receiver)
      const literalNamespaceMember = namespace?.name === '*' && namespace.source && accessedKey(node) !== undefined
      node.forEachChild(child => {
        if (Node.isTypeNode(child) || Node.isImportDeclaration(child)) return
        if ((scope || literalNamespaceMember) && child === receiver) return
        push(child)
      })
    }
  }
  return { scan }
}
