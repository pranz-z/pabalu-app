import type { CauseCode } from '../../shared/causes.js'
import { Node, SyntaxKind, type Project } from 'ts-morph'
import type { Entry } from '../entries/index.js'
import { modulePaths, virtualRoot } from '../project/compiler.js'
import { accessedKey, bindingSource, functionNode, importSite, isWriteOperator, references } from '../project/syntax.js'
import { authReference, authSections, buildOrigins, isAuthFactory, sweepLimit } from './origins.js'
import { sequelizeSetup } from '../sequelize/models.js'

export interface Coverage {
  renderRoots?: ReadonlySet<Node>
  covered: ReadonlySet<Node>
  unreachable: ReadonlySet<Node>
  externalCalls: ReadonlySet<Node>
  queryResults: ReadonlySet<Node>
  escapedAssignments: ReadonlySet<Node>
}

function deferredRenderReference(node: Node) {
  const parent = node.getParent()
  if ((Node.isJsxOpeningElement(parent) || Node.isJsxSelfClosingElement(parent) || Node.isJsxClosingElement(parent)) &&
      parent.getTagNameNode() === node) return true
  if (!Node.isJsxExpression(parent)) return false
  const attr = parent.getParent()
  if (!Node.isJsxAttribute(attr) || !/^(?:action|formAction|on[A-Z].*)$/.test(attr.getNameNode().getText())) return false
  if (Node.isIdentifier(node) || functionNode(node)) return true
  return Node.isCallExpression(node) && Node.isPropertyAccessExpression(node.getExpression()) &&
    accessedKey(node.getExpression()) === 'bind' && node.getArguments().every(arg => Node.isLiteralExpression(arg) || Node.isNullLiteral(arg))
}

export function createSweep(project: Project, generated: ReadonlySet<string>, mongodb = false, sql = false, typeorm = false, sequelize?: import('../sequelize/models.js').SequelizeCatalog, querybuilder = false, koa = false) {
  const origins = buildOrigins(project, generated, { mongodb, sql, typeorm, sequelize, querybuilder, koa })
  function scan(entry: Entry, coverage: Coverage, report: (node: Node, cause: CauseCode, reason: string, dataReach?: true) => void, inspect?: (node: Node) => void) {
    const calls: { node:Node; target:Node; args:Node[]; eager:boolean }[] = []
    const inspected: Node[] = []
    const providers = new Map<Node, string>()
    const visited = new Set<Node>()
    const eagerVisited = new Set<Node>()
    const pending: { node: Node; eager: boolean }[] = [...entry.roots, ...(coverage.renderRoots ?? [])].map(node => ({node,eager:false}))

    while (pending.length) {
      const {node,eager} = pending.pop()!
      const marked = eager ? eagerVisited : visited
      if (marked.has(node) || coverage.unreachable.has(node)) continue
      // A screen's handlers are features of their own. Only a server render skips the functions it never calls.
      if (entry.kind &&
          ((deferredRenderReference(node) && !entry.roots.includes(node)) || (!entry.kind.startsWith('screen-') && functionNode(node) && !coverage.renderRoots?.has(node)))) continue
      inspect?.(node)
      if (visited.size + eagerVisited.size >= sweepLimit) {
        report(entry.site, 'scan.limit', 'Safety sweep reached its reference limit and may reach additional Prisma effects')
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
          const sections = authSections(scope.config,new Set(['providers']))
          for (const provider of sections) {
            providers.set(provider,scope.key)
            push(provider,true)
          }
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
        calls.push({node,target,args,eager})
      }
      if (property || (Node.isBinaryExpression(node) && coverage.escapedAssignments.has(node.getLeft()))) inspected.push(node)
      const receiver = property ? node.getExpression() : undefined
      const namespace = receiver && importSite(receiver)
      const literalNamespaceMember = namespace?.name === '*' && namespace.source && accessedKey(node) !== undefined
      node.forEachChild(child => {
        if (Node.isTypeNode(child) || Node.isImportDeclaration(child)) return
        if ((scope || literalNamespaceMember) && child === receiver) return
        push(child)
      })
    }

    // Parameter origins are tied to call sites from this feature. An independently
    // reachable callback can also run a branch the precise walk skipped locally.
    const scopedCalls = new Map<Node, boolean>()
    const { capability, reachesThroughCallback } = origins.forEntry(call => {
      const known = scopedCalls.get(call)
      if (known !== undefined) return known
      const inScope = visited.has(call) || eagerVisited.has(call) ||
        !!call.getFirstAncestor(ancestor => !!functionNode(ancestor) && visited.has(ancestor))
      scopedCalls.set(call,inScope)
      return inScope
    }, coverage.queryResults)
    const escaped = new Map<Node, boolean>()
    const reachesCallback = (node: Node) => {
      const previous = escaped.get(node)
      if (previous !== undefined) return previous
      const result = reachesThroughCallback(node,coverage.unreachable)
      escaped.set(node,result)
      return result
    }

    const provider = [...providers].find(([section]) => reachesCallback(section))
    if (provider) report(entry.site, 'auth.nextauth', 'NextAuth ' + provider[1] + ' may reach an effect in authorize')
    for (const {node, target, args, eager} of calls) {
      if (sequelize && sequelizeSetup(sequelize, node)) continue
      if (!coverage.covered.has(node) || coverage.externalCalls.has(node)) {
        if (capability(target) || args.some(arg => capability(arg, true))) {
          report(node, 'sweep.reference', 'Reference sweep may reach a Prisma effect or pass a Prisma client', true)
        } else if (!eager && args.some(reachesCallback)) {
          report(node, 'sweep.callback', 'Escaped callback may reach a Prisma effect')
        }
      }
    }
    for (const node of inspected) {
      if (Node.isBinaryExpression(node) && isWriteOperator(node.getOperatorToken().getKind()) &&
          coverage.escapedAssignments.has(node.getLeft()) && reachesCallback(node.getRight())) {
        report(node.getLeft(), 'sweep.callback', 'Assigned callback may reach a Prisma effect')
      }
      if ((Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node)) && !coverage.covered.has(node) && capability(node.getExpression())) {
        const parent = node.getParent()
        const partOfCall = (Node.isCallExpression(parent) && parent.getExpression() === node) ||
          (Node.isTaggedTemplateExpression(parent) && parent.getTag() === node)
        const partOfAccess = (Node.isPropertyAccessExpression(parent) || Node.isElementAccessExpression(parent)) && parent.getExpression() === node
        if (!partOfCall && !partOfAccess) report(node, 'sweep.reference', 'Reference sweep may reach an untracked Prisma client access', true)
      }
    }
  }
  return { scan }
}
