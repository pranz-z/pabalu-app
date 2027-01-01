import { Node, SyntaxKind, type CallExpression, type ObjectLiteralExpression, type Project, type SourceFile } from 'ts-morph'
import { definition, importSite, unwrap } from '../project/syntax.js'
import { location } from '../project/compiler.js'
import { moduleExports, requiredModule, requiredSource } from '../project/commonjs.js'

const testFile = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)__tests__\//
/** A `test` or `tests` folder beside the source, not one inside it: `src/routes/test/` can hold a real route. */
const testFolder = /^(?:(?!(?:src|app|server|routes|lib|api)\/)[^/]+\/)*tests?\//
const isTest = (file: string) => testFile.test(file) || testFolder.test(file)

/** The files routes are read from. A test builds servers of its own, and may mount the real plugins under other prefixes. */
export function serverSources(project: Project) {
  return project.getSourceFiles().filter(source => !source.isDeclarationFile() && !isTest(location(source).file))
}

/** The package and export a name stands for, through imports, `require` and plain bindings: `{ module: 'koa', name: 'default' }`. */
export function originOf(node: Node, depth = 0): { module: string; name: string } | undefined {
  node = unwrap(node)
  if (depth > 6) return
  const imported = importSite(node)
  if (imported) return { module: imported.module, name: imported.name === '*' ? 'default' : imported.name }
  if (Node.isCallExpression(node)) {
    const module = requiredModule(node)
    return module ? { module, name: 'default' } : undefined
  }
  if (Node.isPropertyAccessExpression(node)) {
    const base = originOf(node.getExpression(), depth + 1)
    return base ? { module: base.module, name: node.getName() } : undefined
  }
  if (!Node.isIdentifier(node)) return
  const declaration = node.getSymbol()?.getDeclarations()[0]
  if (Node.isVariableDeclaration(declaration) && Node.isIdentifier(declaration.getNameNode())) {
    const init = declaration.getInitializer()
    return init ? originOf(init, depth + 1) : undefined
  }
  if (Node.isBindingElement(declaration)) {
    const owner = declaration.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getInitializer()
    const module = owner && requiredModule(unwrap(owner))
    return module ? { module, name: declaration.getPropertyNameNode()?.getText() ?? declaration.getName() } : undefined
  }
}

/** The object literal a CommonJS export, a `require` or a `const` stands for. */
export function objectOf(node: Node, depth = 0): ObjectLiteralExpression | undefined {
  if (depth > 10) return
  node = unwrap(node)
  if (Node.isObjectLiteralExpression(node)) return node
  if (Node.isCallExpression(node)) {
    const source = requiredSource(node)
    const value = source && moduleExports(source)
    return value ? objectOf(value, depth + 1) : undefined
  }
  if (Node.isIdentifier(node)) {
    const declaration = definition(node)
    if (Node.isVariableDeclaration(declaration) && declaration.getInitializer()) return objectOf(declaration.getInitializerOrThrow(), depth + 1)
  }
}

/**
 * The thing a name stands for, where `made` says which expressions (or parameters) create one:
 * follows bindings, imports, `require` and CommonJS or ES exports, as the Express reader does for routers.
 */
export function resolver<T>(made: (node: Node) => T | undefined): (node: Node | undefined, depth?: number) => T | undefined {
  function find(node: Node | undefined, depth = 0): T | undefined {
    if (!node || depth > 10) return
    node = unwrap(node)
    const own = made(node)
    if (own) return own
    if (Node.isCallExpression(node)) {
      const source = requiredSource(node)
      return source ? find(moduleExports(source), depth + 1) : undefined
    }
    if (Node.isPropertyAccessExpression(node)) {
      const base = objectOf(node.getExpression(), depth + 1)
      const property = base?.getProperty(node.getName())
      if (Node.isPropertyAssignment(property)) return find(property.getInitializer(), depth + 1)
      if (Node.isShorthandPropertyAssignment(property)) return find(property.getNameNode(), depth + 1)
      return importSite(node.getExpression())?.name === '*' ? find(definition(node), depth + 1) : undefined
    }
    if (Node.isIdentifier(node)) {
      const parent = node.getParent()
      const symbol = Node.isShorthandPropertyAssignment(parent) ? parent.getValueSymbol() : node.getSymbol()
      const declaration = (symbol?.isAlias() ? symbol.getAliasedSymbol() : symbol)?.getDeclarations()[0]
      return declaration === node ? undefined : find(declaration, depth + 1)
    }
    if (Node.isVariableDeclaration(node)) return Node.isIdentifier(node.getNameNode()) ? find(node.getInitializer(), depth + 1) : undefined
    if (Node.isBindingElement(node)) {
      const owner = node.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getInitializer()
      const base = owner && objectOf(owner, depth + 1)
      const property = base?.getProperty(node.getPropertyNameNode()?.getText() ?? node.getName())
      if (Node.isPropertyAssignment(property)) return find(property.getInitializer(), depth + 1)
      if (Node.isShorthandPropertyAssignment(property)) return find(property.getNameNode(), depth + 1)
      return
    }
    if (Node.isExportAssignment(node)) return find(node.getExpression(), depth + 1)
    if (Node.isPropertyAssignment(node)) return find(node.getInitializer(), depth + 1)
    if (Node.isShorthandPropertyAssignment(node)) return find(node.getNameNode(), depth + 1)
    if (Node.isSourceFile(node)) return find(moduleExports(node), depth + 1)
  }
  return find
}

/**
 * `function routes(app) {…}` called as `routes(app)`: what the parameter stands for, when every call passes the same one.
 * `find` says what an argument stands for.
 */
export function passedTo<T>(sources: SourceFile[], find: (node: Node | undefined) => T | undefined): (node: Node) => T | undefined {
  const isFunction = (node: Node) => Node.isFunctionDeclaration(node) || Node.isArrowFunction(node) || Node.isFunctionExpression(node)
  // `module.exports = app => {…}` names the whole assignment as the export's declaration.
  const functionOf = resolver<Node>(node => {
    const value = Node.isBinaryExpression(node) ? unwrap(node.getRight()) : node
    return isFunction(value) ? value : undefined
  })
  const holds = (node: Node) => Node.isIdentifier(node) || Node.isPropertyAccessExpression(node) || Node.isCallExpression(node)
  let calls: Map<Node, CallExpression[]> | undefined
  const passing = new Set<Node>()
  return node => {
    if (!Node.isParameterDeclaration(node) || passing.has(node)) return
    const owner = node.getParent()
    if (!Node.isFunctionDeclaration(owner) && !Node.isArrowFunction(owner) && !Node.isFunctionExpression(owner)) return
    if (!calls) {
      calls = new Map()
      for (const source of sources) {
        source.forEachDescendant(call => {
          if (!Node.isCallExpression(call) || !call.getArguments().some(holds)) return
          const target = functionOf(call.getExpression())
          if (target) calls!.set(target, [...calls!.get(target) ?? [], call])
        })
      }
    }
    passing.add(node)
    const at = owner.getParameters().indexOf(node)
    const given = new Set((calls.get(owner) ?? []).map(call => find(call.getArguments()[at])))
    passing.delete(node)
    return given.size === 1 ? [...given][0] : undefined
  }
}
