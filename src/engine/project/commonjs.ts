import { Node, SyntaxKind, type CallExpression, type SourceFile } from 'ts-morph'
import { projectPath } from './compiler.js'

/** The module a `require('…')` call names, when it is a literal. */
export function requiredModule(node: Node) {
  if (!Node.isCallExpression(node) || node.getExpression().getText() !== 'require') return
  const [argument] = node.getArguments()
  return argument && (Node.isStringLiteral(argument) || Node.isNoSubstitutionTemplateLiteral(argument)) ? argument.getLiteralText() : undefined
}

/** `require('./file')` gives the project file it names. */
export function requiredSource(call: CallExpression): SourceFile | undefined {
  const specifier = requiredModule(call)
  if (!specifier?.startsWith('.')) return
  const base = projectPath(call.getSourceFile().getDirectoryPath(), specifier)
  if (!base) return
  const project = call.getProject()
  for (const candidate of [base, ...['.ts', '.tsx', '.js', '.cjs', '.mjs', '.jsx'].map(ext => base + ext), ...['/index.ts', '/index.js'].map(ext => base + ext)]) {
    const found = project.getSourceFile(candidate)
    if (found) return found
  }
}

function assignment(statement: Node) {
  if (!Node.isExpressionStatement(statement)) return
  const expression = statement.getExpression()
  if (Node.isBinaryExpression(expression) && expression.getOperatorToken().getKind() === SyntaxKind.EqualsToken) return expression
}

/** The value a CommonJS file exports with `module.exports = …` (the last one), or its `export default`. */
export function moduleExports(source: SourceFile): Node | undefined {
  let found: Node | undefined
  for (const statement of source.getStatements()) {
    const expression = assignment(statement)
    if (expression?.getLeft().getText() === 'module.exports') found = expression.getRight()
  }
  if (found) return found
  const exported = source.getExportAssignments().find(item => !item.isExportEquals()) ?? source.getExportAssignments()[0]
  return exported?.getExpression()
}

/** `module.exports.name = …` and `exports.name = …` at the top of a file, in order. */
export function exportedProperties(source: SourceFile): [string, Node][] {
  const found: [string, Node][] = []
  for (const statement of source.getStatements()) {
    const expression = assignment(statement)
    const left = expression?.getLeft()
    if (!left || !Node.isPropertyAccessExpression(left)) continue
    const base = left.getExpression().getText()
    if (base === 'module.exports' || base === 'exports') found.push([left.getName(), expression!.getRight()])
  }
  return found
}
