import { posix } from 'node:path'
import { ts } from 'ts-morph'

const configNames = ['prisma.config.ts', 'prisma.config.mts', 'prisma.config.cts', 'prisma.config.js', 'prisma.config.mjs', 'prisma.config.cjs']

/** The config file of the project folder `folder` ('' or 'dir/'), if it is among the scanned files. */
export function prismaConfigFile(files: Map<string, string>, folder: string) {
  return configNames.map(name => folder + name).find(file => files.has(file))
}

/**
 * The `schema` setting of a `prisma.config.*` file, as a path relative to the config file. Only a static
 * answer counts: a string, a template without substitutions, or `path.join/resolve` of such strings
 * (a leading `__dirname` or `import.meta.dirname` is the config's own folder). Anything computed gives `undefined`.
 */
export function configuredSchema(source: string, name: string): string | undefined {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true)
  const objects = new Set<ts.ObjectLiteralExpression>()
  const bindings = new Map<string, ts.Expression>()
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) bindings.set(declaration.name.text, declaration.initializer)
    }
  }
  const unwrap = (node: ts.Expression): ts.Expression => {
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) return unwrap(node.expression)
    return node
  }
  function collect(node: ts.Expression | undefined, depth = 0) {
    if (!node || depth > 4) return
    node = unwrap(node)
    if (ts.isObjectLiteralExpression(node)) objects.add(node)
    else if (ts.isCallExpression(node)) collect(node.arguments[0], depth + 1)
    else if (ts.isIdentifier(node)) collect(bindings.get(node.text), depth + 1)
  }
  for (const statement of file.statements) {
    if (ts.isExportAssignment(statement)) collect(statement.expression)
    // module.exports = defineConfig({ ... })
    if (ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression) && /^module\.exports$/.test(statement.expression.left.getText())) collect(statement.expression.right)
  }
  for (const object of objects) {
    for (const property of object.properties) {
      if (ts.isShorthandPropertyAssignment(property) && property.name.text === 'schema') {
        const bound = bindings.get('schema')
        return bound && staticPath(bound, bindings)
      }
      if (!ts.isPropertyAssignment(property) || (!ts.isIdentifier(property.name) && !ts.isStringLiteral(property.name)) || property.name.text !== 'schema') continue
      return staticPath(property.initializer, bindings)
    }
  }
}

function staticPath(node: ts.Expression, bindings: Map<string, ts.Expression>, depth = 0): string | undefined {
  if (depth > 4) return
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return staticPath(node.expression, bindings, depth + 1)
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isIdentifier(node)) {
    const bound = bindings.get(node.text)
    return bound && staticPath(bound, bindings, depth + 1)
  }
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return
  const method = node.expression.name.text
  if (method !== 'join' && method !== 'resolve') return
  const parts: string[] = []
  node.arguments.forEach((argument, index) => {
    const text = argument.getText()
    if (index === 0 && /^(?:__dirname|import\.meta\.dirname)$/.test(text)) return
    parts.push(staticPath(argument, bindings, depth + 1) ?? '\0')
  })
  if (!parts.length || parts.includes('\0')) return
  return posix.join(...parts.map(part => part.replaceAll('\\', '/')))
}
