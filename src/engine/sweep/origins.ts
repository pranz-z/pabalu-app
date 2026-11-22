import { Node, SyntaxKind, type Project } from 'ts-morph'
import { annotatedTransaction, prismaModule } from '../project/prisma.js'
import { accessedKey, bindingSource, functionNode, importSite, isWriteOperator, references, staticKey, unwrap } from '../project/syntax.js'

const queryNames = /^(?:find\w*|count|aggregate\w*|groupBy|create\w*|update\w*|upsert\w*|delete\w*|\$\w+)$/

export function buildOrigins(project: Project, generated: ReadonlySet<string>) {
  const assignments = new Map<Node, Node[]>()
  const members = new Map<string, Node[]>()
  const propertyWrites = new Map<Node, Node[]>()
  const returns = new Map<Node, Node[]>()
  const transactionParameters = new Set<Node>()

  function candidates(target: Node, seen = new Set<Node>()): Node[] {
    target = unwrap(target)
    if (seen.has(target) || seen.size >= 20) return []
    seen.add(target)
    if (functionNode(target)) return [target]
    if (Node.isVariableDeclaration(target) && target.getInitializer()) return candidates(target.getInitializerOrThrow(),seen)
    return references(target).flatMap(declaration => candidates(declaration,seen))
  }

  for (const source of project.getSourceFiles()) {
    if (source.isDeclarationFile()) continue
    source.forEachDescendant(node => {
      if (Node.isReturnStatement(node)) {
        const value = node.getExpression()
        const fn = node.getFirstAncestor(ancestor => !!functionNode(ancestor))
        if (fn && value) returns.set(fn, [...(returns.get(fn) ?? []), value])
      }
      if (Node.isCallExpression(node) || Node.isNewExpression(node)) {
        for (const candidate of candidates(node.getExpression())) {
          functionNode(candidate)?.getParameters().forEach((parameter,index) => {
            const argument = node.getArguments()[index]
            if (argument) assignments.set(parameter, [...(assignments.get(parameter) ?? []), argument])
          })
        }
      }
      if (Node.isCallExpression(node) && accessedKey(node.getExpression()) === '$transaction') {
        const target = node.getArguments()[0]
        if (target) {
          for (const fn of [target, ...references(target)]) {
            const parameter = functionNode(fn)?.getParameters()[0]
            if (parameter) transactionParameters.add(parameter)
          }
        }
      }
      if (!Node.isBinaryExpression(node) || !isWriteOperator(node.getOperatorToken().getKind())) return
      const lhs = node.getLeft(), value = node.getRight()
      for (const decl of references(lhs)) assignments.set(decl, [...(assignments.get(decl) ?? []), value])
      if (Node.isPropertyAccessExpression(lhs) || Node.isElementAccessExpression(lhs)) {
        const name = accessedKey(lhs)
        for (const decl of references(lhs.getExpression())) {
          propertyWrites.set(decl, [...(propertyWrites.get(decl) ?? []), value])
        }
        if (name && (lhs.getExpression().getText() === 'globalThis' || !references(lhs).length)) {
          const key = lhs.getExpression().getText() === 'globalThis' ? 'globalThis.' + name : name
          members.set(key, [...(members.get(key) ?? []), value])
        }
      }
    })
  }

  function capability(start: Node, contents = false) {
    const seen = new Set<Node>()
    const pending = [start]
    while (pending.length && seen.size < 260) {
      let node = unwrap(pending.pop()!)
      if (seen.has(node)) continue
      seen.add(node)
      if (Node.isAwaitExpression(node)) node = unwrap(node.getExpression())
      if (Node.isParameterDeclaration(node) &&
          (transactionParameters.has(node) || annotatedTransaction(node,generated))) return true
      if (Node.isNewExpression(node)) {
        const target = node.getExpression()
        const imported = importSite(target)
        if (imported?.name === 'PrismaClient' && prismaModule(target,imported.module,generated)) return true
        if (!imported && /(?:^|\.)PrismaClient$/.test(target.getText()) && !references(target).length) return true
        pending.push(...references(target).filter(decl => Node.isVariableDeclaration(decl)))
        if (contents) pending.push(...node.getArguments(), ...references(target))
      } else if (Node.isCallExpression(node)) {
        const target = unwrap(node.getExpression())
        const name = accessedKey(target)
        if (name === '$extends' && (Node.isPropertyAccessExpression(target) || Node.isElementAccessExpression(target))) pending.push(target.getExpression())
        else if (!name || !queryNames.test(name)) {
          for (const candidate of [target, ...references(target)]) {
            const fn = functionNode(candidate)
            const body = fn?.getBody()
            if (body && !Node.isBlock(body)) pending.push(body)
            pending.push(...(returns.get(candidate) ?? []))
            if (Node.isVariableDeclaration(candidate) && candidate.getInitializer()) {
              const init = candidate.getInitializerOrThrow()
              if (functionNode(init)) pending.push(...(returns.get(init) ?? []), ...(!Node.isBlock(functionNode(init)!.getBody() ?? init) ? [functionNode(init)!.getBody() ?? init] : []))
            }
          }
          if (contents) pending.push(...node.getArguments())
        }
      } else if (Node.isIdentifier(node)) {
        pending.push(...references(node))
      } else if (Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node)) {
        const receiver = node.getExpression()
        const key = accessedKey(node)
        pending.push(...references(node), receiver)
        if (key) pending.push(...(members.get(receiver.getText() === 'globalThis' ? 'globalThis.' + key : key) ?? []))
        for (const declaration of references(receiver)) {
          if (!Node.isVariableDeclaration(declaration)) continue
          const init = declaration.getInitializer()
          if (!init || !Node.isObjectLiteralExpression(init)) continue
          const properties = key ? [init.getProperty(key)].filter(item => item !== undefined) : init.getProperties()
          pending.push(...properties)
        }
      } else if (Node.isVariableDeclaration(node) || Node.isPropertyDeclaration(node) || Node.isPropertyAssignment(node) || Node.isParameterDeclaration(node) || Node.isExportAssignment(node)) {
        const init = Node.isExportAssignment(node) ? node.getExpression() : node.getInitializer()
        if (init) pending.push(init)
      } else if (Node.isShorthandPropertyAssignment(node)) {
        pending.push(node.getNameNode())
      } else if (Node.isBindingElement(node)) {
        const binding = bindingSource(node)
        if (binding) pending.push(binding.owner)
      } else if (Node.isBinaryExpression(node)) {
        const operator = node.getOperatorToken().getKind()
        if (operator === SyntaxKind.BarBarToken || operator === SyntaxKind.QuestionQuestionToken || operator === SyntaxKind.AmpersandAmpersandToken || isWriteOperator(operator)) pending.push(node.getLeft(), node.getRight())
      } else if (Node.isConditionalExpression(node)) {
        pending.push(node.getWhenTrue(), node.getWhenFalse())
      } else if (contents && (Node.isObjectLiteralExpression(node) || Node.isArrayLiteralExpression(node) || Node.isSpreadAssignment(node) || Node.isSpreadElement(node))) {
        node.forEachChild(child => { pending.push(child) })
      } else if (Node.isThisExpression(node)) {
        const owner = node.getFirstAncestor(ancestor => Node.isClassDeclaration(ancestor) || Node.isClassExpression(ancestor))
        if (owner && (Node.isClassDeclaration(owner) || Node.isClassExpression(owner)) && contents) pending.push(...owner.getProperties())
      }
      pending.push(...(assignments.get(node) ?? []))
      if (contents) pending.push(...(propertyWrites.get(node) ?? []))
    }
    return pending.length > 0
  }

  function reachesThroughCallback(start: Node, unreachable: ReadonlySet<Node>) {
    const expanded = new Set<Node>()
    const inspected = new Set<Node>()
    const queue: { node: Node; callable: boolean }[] = [{node:start,callable:false}]
    while (queue.length && inspected.size + expanded.size < 600) {
      const { node, callable } = queue.pop()!
      if (!callable && unreachable.has(node) && !functionNode(node)) continue
      const inside = callable || !!functionNode(node)
      const visited = inside ? inspected : expanded
      if (visited.has(node)) continue
      visited.add(node)
      const enqueue = (value: Node) => queue.push({node:value,callable:inside})
      if (inside && (Node.isCallExpression(node) || Node.isTaggedTemplateExpression(node) || Node.isNewExpression(node))) {
        const target = Node.isTaggedTemplateExpression(node) ? node.getTag() : node.getExpression()
        const args = Node.isTaggedTemplateExpression(node) ? [node.getTemplate()] : node.getArguments()
        if (capability(target) || args.some(arg => capability(arg,true))) return true
      }
      if (inside && Node.isReturnStatement(node) && node.getExpression() && capability(node.getExpressionOrThrow(),true)) return true
      if (Node.isIdentifier(node) || Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node)) {
        for (const declaration of references(node)) if (declaration.getSourceFile().getFilePath().startsWith('/project/')) enqueue(declaration)
      }
      const binding = bindingSource(node)
      if (binding) enqueue(binding.owner)
      for (const value of assignments.get(node) ?? []) enqueue(value)
      for (const value of propertyWrites.get(node) ?? []) enqueue(value)
      if (Node.isCallExpression(node) && !inside && capability(node.getExpression())) continue
      node.forEachChild(child => { if (!Node.isTypeNode(child)) enqueue(child) })
    }
    return queue.length > 0
  }

  function memberDeclarations(node: Node) {
    const name = accessedKey(node)
    return name ? members.get(name) ?? [] : []
  }

  return { capability, reachesThroughCallback, assignments, memberDeclarations }
}

export function authReference(node: Node) {
  if (!Node.isIdentifier(node) && !Node.isPropertyAccessExpression(node) && !Node.isElementAccessExpression(node)) return
  const name = Node.isIdentifier(node) ? undefined : accessedKey(node)
  for (const decl of Node.isIdentifier(node) ? references(node) : references(node.getExpression())) {
    const bound = bindingSource(decl)
    const key = name ?? bound?.key
    const owner = bound?.owner ?? decl
    if (!key || !['auth', 'signOut', 'signIn', 'handlers'].includes(key) || !Node.isVariableDeclaration(owner)) continue
    const init = owner.getInitializer()
    if (!init || !Node.isCallExpression(init) || !isAuthFactory(init.getExpression())) continue
    return { key, config: init.getArguments()[0], declaration: decl }
  }
}

export function isAuthFactory(node: Node, visited = new Set<Node>()): boolean {
  node = unwrap(node)
  if (visited.has(node) || visited.size >= 12) return false
  visited.add(node)
  const imported = importSite(node)
  if (imported?.module === 'next-auth' && (imported.name === 'default' || imported.name === 'NextAuth')) return true
  return references(node).some(decl => Node.isVariableDeclaration(decl) && !!decl.getInitializer() &&
    isAuthFactory(decl.getInitializerOrThrow(),visited))
}

export function authSections(config: Node, sections: Set<string>) {
  const seen = new Set<Node>()
  const pending = [config]
  const selected: Node[] = []
  while (pending.length && seen.size < 100) {
    const node = unwrap(pending.pop()!)
    if (seen.has(node)) continue
    seen.add(node)
    if (Node.isObjectLiteralExpression(node)) {
      for (const property of node.getProperties()) {
        if (Node.isSpreadAssignment(property)) pending.push(property.getExpression())
        else if (sections.has(staticKey(property.getNameNode()) ?? '')) selected.push(property)
      }
    } else if (Node.isIdentifier(node)) {
      pending.push(...references(node))
    } else if (Node.isVariableDeclaration(node) && node.getInitializer()) {
      pending.push(node.getInitializerOrThrow())
    } else if (Node.isConditionalExpression(node)) {
      pending.push(node.getWhenTrue(), node.getWhenFalse())
    } else {
      selected.push(node)
    }
  }
  return selected
}
