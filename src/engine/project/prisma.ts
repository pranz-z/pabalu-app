import { Node } from 'ts-morph'
import { modulePaths } from './compiler.js'
import { importSite, references } from './syntax.js'

export function prismaModule(site: Node, specifier: string, generated: ReadonlySet<string>) {
  return specifier === '@prisma/client' || specifier.startsWith('@prisma/client/') ||
    modulePaths(site, specifier).some(path => [...generated].some(root => path === root || path.startsWith(root + '/')))
}

export function annotatedTransaction(node: Node, generated: ReadonlySet<string>) {
  const seen = new Set<Node>()
  function inspect(type: Node | undefined): boolean {
    if (!type || seen.has(type) || seen.size >= 30) return false
    seen.add(type)
    if (!Node.isTypeReference(type)) return false
    const name = type.getTypeName()
    if (Node.isQualifiedName(name) && name.getRight().getText() === 'TransactionClient') {
      const left = name.getLeft()
      const namespace = Node.isQualifiedName(left) ? left.getLeft() : left
      const imported = importSite(namespace)
      if (imported && prismaModule(namespace, imported.module, generated)) {
        return imported.name === 'Prisma' || (imported.name === '*' && Node.isQualifiedName(left) && left.getRight().getText() === 'Prisma')
      }
    }
    const imported = importSite(name)
    if (imported?.name === 'TransactionClient' && prismaModule(name, imported.module, generated)) return true
    return references(name).some(decl => Node.isTypeAliasDeclaration(decl) && inspect(decl.getTypeNode()))
  }
  return (Node.isParameterDeclaration(node) || Node.isVariableDeclaration(node)) && inspect(node.getTypeNode())
}
