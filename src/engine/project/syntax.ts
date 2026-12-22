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

// Files are only added while a project is being built, before anything is asked about them. After that a
// node's symbol can't change, and a large project asks about the same node once per feature.
const referenced = new WeakMap<Node, Node[]>()
const imports = new WeakMap<Node, { site: ImportSite | undefined }>()
interface ImportSite { module: string; name: string; source?: import('ts-morph').SourceFile }

/** The declarations a name stands for. The array is shared: copy it before changing it. */
export function references(node: Node): Node[] {
  let known = referenced.get(node)
  if (!known) referenced.set(node, known = findReferences(node))
  return known
}

function findReferences(node: Node): Node[] {
  const parent = node.getParent()
  const symbol = parent && Node.isShorthandPropertyAssignment(parent) && parent.getNameNode() === node
    ? parent.getValueSymbol() : node.getSymbol()
  return declarations(symbol)
}

export function importSite(node: Node): ImportSite | undefined {
  let known = imports.get(node)
  if (!known) imports.set(node, known = { site: findImport(node) })
  return known.site
}

function findImport(node: Node): ImportSite | undefined {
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

/** The declaration a name stands for, through imports. */
export function definition(node: Node): Node | undefined {
  let symbol = node.getSymbol()
  if (symbol?.isAlias()) symbol = symbol.getAliasedSymbol()
  return symbol?.getDeclarations()[0]
}

export function constInitializer(node: Node): Node | undefined {
  const declaration = definition(node)
  if (!declaration || !Node.isVariableDeclaration(declaration)) return
  if (declaration.getFirstAncestorByKind(SyntaxKind.VariableDeclarationList)?.getDeclarationKind() !== 'const') return
  const init = declaration.getInitializer()
  return init && unwrap(init)
}

/** An expression without casts, parentheses and `await`. */
export function strip(node: Node): Node {
  let current = unwrap(node)
  // Awaiting a reference gives the same reference.
  while (Node.isAsExpression(current) || Node.isSatisfiesExpression(current) || Node.isParenthesizedExpression(current) || Node.isNonNullExpression(current) || Node.isAwaitExpression(current)) current = unwrap(current.getExpression())
  return current
}

/** A string the code fixes statically: a literal, a `const` holding one, or a property of a `const` object of them. */
export function staticString(node: Node, depth = 0): string | undefined {
  if (depth > 8) return
  const value = strip(node)
  if (Node.isStringLiteral(value) || Node.isNoSubstitutionTemplateLiteral(value)) return value.getLiteralText()
  if (Node.isIdentifier(value)) {
    const init = constInitializer(value)
    return init && staticString(init, depth + 1)
  }
  if (Node.isPropertyAccessExpression(value) || Node.isElementAccessExpression(value)) {
    const key = Node.isPropertyAccessExpression(value) ? value.getName() : (() => { const arg = value.getArgumentExpression(); return arg && staticString(arg, depth + 1) })()
    const base = strip(value.getExpression())
    const object = Node.isIdentifier(base) ? constInitializer(base) : undefined
    const target = object && strip(object)
    if (!key || !target || !Node.isObjectLiteralExpression(target)) return
    const property = target.getProperty(key)
    if (property && Node.isPropertyAssignment(property)) return staticString(property.getInitializerOrThrow(), depth + 1)
  }
}
