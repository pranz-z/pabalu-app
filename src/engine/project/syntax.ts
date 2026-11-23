import { Node, SyntaxKind, type Symbol as MorphSymbol } from 'ts-morph'

export function unwrap(node: Node): Node {
  while (Node.isParenthesizedExpression(node) || Node.isAsExpression(node) ||
    Node.isTypeAssertion(node) || Node.isNonNullExpression(node) || Node.isSatisfiesExpression(node)) {
    node = node.getExpression()
  }
  return node
}

export function declarations(symbol: MorphSymbol | undefined): Node[] {
  return (symbol?.getAliasedSymbol() ?? symbol)?.getDeclarations() ?? []
}

export function references(node: Node): Node[] {
  const parent = node.getParent()
  const symbol = parent && Node.isShorthandPropertyAssignment(parent) && parent.getNameNode() === node
    ? parent.getValueSymbol() : node.getSymbol()
  return declarations(symbol)
}

export function importSite(node: Node): { module: string; name: string; source?: import('ts-morph').SourceFile } | undefined {
  for (const declaration of node.getSymbol()?.getDeclarations() ?? []) {
    if (Node.isImportSpecifier(declaration)) {
      const parent = declaration.getImportDeclaration()
      return { module: parent.getModuleSpecifierValue(), name: declaration.getName(), source: parent.getModuleSpecifierSourceFile() }
    }
    if (Node.isImportClause(declaration) || Node.isNamespaceImport(declaration)) {
      const parent = declaration.getFirstAncestorByKind(SyntaxKind.ImportDeclaration)
      if (parent) return { module: parent.getModuleSpecifierValue(), name: Node.isImportClause(declaration) ? 'default' : '*', source: parent.getModuleSpecifierSourceFile() }
    }
  }
  if (Node.isPropertyAccessExpression(node)) {
    const base = importSite(node.getExpression())
    if (base?.name === '*') return { ...base, name: node.getName() }
  }
}

export function staticKey(node: Node): string | undefined {
  if (Node.isIdentifier(node) || Node.isPrivateIdentifier(node)) return node.getText()
  if (Node.isStringLiteral(node) || Node.isNumericLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) return node.getLiteralText()
  if (Node.isComputedPropertyName(node)) {
    const value = node.getExpression()
    if (!Node.isIdentifier(value)) return staticKey(value)
  }
}

export function accessedKey(node: Node): string | undefined {
  if (Node.isPropertyAccessExpression(node)) return node.getName()
  if (Node.isElementAccessExpression(node)) {
    const argument = node.getArgumentExpression()
    if (argument && !Node.isIdentifier(argument)) return staticKey(argument)
  }
}

export function functionNode(node: Node) {
  if (Node.isFunctionDeclaration(node) || Node.isArrowFunction(node) || Node.isFunctionExpression(node) ||
      Node.isMethodDeclaration(node) || Node.isGetAccessorDeclaration(node) || Node.isSetAccessorDeclaration(node) ||
      Node.isConstructorDeclaration(node)) return node
}
export type FunctionNode = NonNullable<ReturnType<typeof functionNode>>

export function directive(node: Node, value = 'use server') {
  if (!Node.isBlock(node) && !Node.isSourceFile(node)) return false
  for (const statement of node.getStatements()) {
    if (!Node.isExpressionStatement(statement) || !Node.isStringLiteral(statement.getExpression())) return false
    if (statement.getExpression().getText().slice(1,-1) === value) return true
  }
  return false
}

export function bindingSource(node: Node) {
  if (!Node.isBindingElement(node)) return
  const parent = node.getParent()
  const owner = parent.getParent()
  if (!Node.isVariableDeclaration(owner) && !Node.isParameterDeclaration(owner) && !Node.isBindingElement(owner)) return
  const key = Node.isArrayBindingPattern(parent) ? String(parent.getElements().indexOf(node)) : staticKey(node.getPropertyNameNode() ?? node.getNameNode())
  return { owner, key }
}

export function isWriteOperator(kind: SyntaxKind) {
  return kind >= SyntaxKind.FirstAssignment && kind <= SyntaxKind.LastAssignment
}
