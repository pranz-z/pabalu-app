import { Node, SyntaxKind, type Expression, type Project } from 'ts-morph'
import { definition, staticString, strip } from '../project/syntax.js'
import { mongooseConnection, mongooseName, mongooseRoot, mongoSite } from './modules.js'
import { modelCall } from './schema.js'

export type Handle = 'client' | 'db' | 'collection'

const limit = 8
/** `=` and the logical assignments (`??=`, `||=`, `&&=`): each can give the variable the right-hand value. */
const assigning = new Set([SyntaxKind.EqualsToken, SyntaxKind.QuestionQuestionEqualsToken, SyntaxKind.BarBarEqualsToken, SyntaxKind.AmpersandAmpersandEqualsToken])
const globalNames = new Set(['global', 'globalThis'])

/** `global`, `globalThis`, or a `const` alias of one (`const g = global as typeof globalThis & {...}`). */
function isGlobal(node: Node, depth = 0): boolean {
  const value = strip(node)
  if (!Node.isIdentifier(value) || depth > limit) return false
  const declaration = definition(value)
  // The real `global` is declared only in type libraries.
  if (!declaration || declaration.getSourceFile().isDeclarationFile()) return globalNames.has(value.getText())
  if (!Node.isVariableDeclaration(declaration)) return false
  // A `let` counts when every value it gets is `global` (MongoDB's own Next.js example writes `let globalWithMongo = global as ...`).
  const values = declaration.getFirstAncestorByKind(SyntaxKind.VariableDeclarationList)?.getDeclarationKind() === 'const'
    ? [declaration.getInitializer()].filter((item): item is Expression => !!item) : assignments(declaration)
  return values.length > 0 && values.every(item => isGlobal(item, depth + 1))
}

/** Every value assigned to a global property, across the project. */
const globals = new WeakMap<Project, Map<string, Expression[]>>()
function globalAssignments(project: Project, name: string): Expression[] {
  let known = globals.get(project)
  if (!known) globals.set(project, known = new Map())
  const cached = known.get(name)
  if (cached) return cached
  const found: Expression[] = []
  known.set(name, found)
  for (const source of project.getSourceFiles()) {
    if (source.isDeclarationFile() || !source.getFullText().includes(name)) continue
    for (const binary of source.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
      if (!assigning.has(binary.getOperatorToken().getKind())) continue
      const left = strip(binary.getLeft())
      if (Node.isPropertyAccessExpression(left) && left.getName() === name && isGlobal(left.getExpression())) found.push(binary.getRight())
    }
  }
  return found
}

/**
 * The walk asks what every identifier it reads stands for, so each answer is kept: per node for the top-level questions,
 * per declaration for the reference search. ts-morph keeps one wrapper per node while a project lives.
 */
const assigned = new WeakMap<Node, Expression[]>()
function remembered<T>(cache: WeakMap<Node, { value: T }>, node: Node, find: () => T): T {
  const hit = cache.get(node)
  if (hit) return hit.value
  const value = find()
  cache.set(node, { value })
  return value
}

/** Every value a `let` or `var` gets: its initializer and each `name = value` (or `??=`, `||=`, `&&=`) anywhere. */
function assignments(declaration: import('ts-morph').VariableDeclaration): Expression[] {
  const known = assigned.get(declaration)
  if (known) return known
  const found: Expression[] = []
  assigned.set(declaration, found)
  const init = declaration.getInitializer()
  if (init) found.push(init)
  const name = declaration.getNameNode()
  if (!Node.isIdentifier(name)) return found
  for (const reference of name.findReferencesAsNodes()) {
    const parent = reference.getParent()
    if (Node.isBinaryExpression(parent) && assigning.has(parent.getOperatorToken().getKind()) && strip(parent.getLeft()) === reference) found.push(parent.getRight())
  }
  return found
}

/** One kind when every value is a handle of it; otherwise nothing. */
function all(values: Node[], resolve: (node: Node) => Handle | undefined): Handle | undefined {
  if (!values.length) return
  const kinds = new Set(values.map(resolve))
  return kinds.size === 1 ? [...kinds][0] : undefined
}

const isMongoClientClass = (node: Node) => {
  const value = strip(node)
  const site = mongoSite(value)
  if (site?.module === 'mongodb' && site.name === 'MongoClient') return true
  return Node.isPropertyAccessExpression(value) && value.getName() === 'MongoClient' && mongoSite(strip(value.getExpression()))?.module === 'mongodb'
}

/** The returns of a local function a call runs, when the callee is a function declared in the project. */
function returnsOf(call: import('ts-morph').CallExpression): Node[] | undefined {
  const callee = strip(call.getExpression())
  let target: Node | undefined = Node.isIdentifier(callee) ? definition(callee) : undefined
  if (target && Node.isVariableDeclaration(target)) target = target.getInitializer()
  if (!target || !(Node.isFunctionDeclaration(target) || Node.isArrowFunction(target) || Node.isFunctionExpression(target))) return
  if (target.getSourceFile().isDeclarationFile()) return
  const body = target.getBody()
  if (!body) return
  if (!Node.isBlock(body)) return [body]
  const returns = body.getDescendantsOfKind(SyntaxKind.ReturnStatement)
    .filter(item => item.getFirstAncestor(node => Node.isFunctionLikeDeclaration(node) || Node.isArrowFunction(node)) === target)
  return returns.map(item => item.getExpression()).filter((item): item is Expression => !!item)
}

/** The value a named property has on what a node evaluates to: `{ client, db }` returned by a helper. */
function property(node: Node, key: string, depth: number): Node[] | undefined {
  const value = strip(node)
  if (Node.isObjectLiteralExpression(value)) {
    const item = value.getProperty(key)
    if (item && Node.isPropertyAssignment(item)) return [item.getInitializerOrThrow()]
    if (item && Node.isShorthandPropertyAssignment(item)) return [item.getNameNode()]
    return
  }
  if (Node.isCallExpression(value)) {
    const returns = returnsOf(value)
    if (!returns?.length) return
    const found = returns.map(item => property(item, key, depth + 1))
    return found.every(item => item?.length) ? found.flat() as Node[] : undefined
  }
  if (Node.isIdentifier(value) && depth < limit) {
    const declaration = definition(value)
    if (declaration && Node.isVariableDeclaration(declaration)) {
      const init = declaration.getInitializer()
      return init ? property(init, key, depth + 1) : undefined
    }
  }
}

/**
 * What a node is, statically: a MongoDB client, a database, or a collection. Follows the shapes driver
 * apps use (see the design): constants and imports, `let`s and global properties whose every assignment
 * is a handle, local helpers whose every return is one, and `{ client, db }` objects they return.
 */
const handles = new WeakMap<Node, { value: Handle | undefined }>()
export function staticHandle(node: Node, depth = 0): Handle | undefined {
  return depth === 0 ? remembered(handles, node, () => findHandle(node, 0)) : findHandle(node, depth)
}

function findHandle(node: Node, depth: number): Handle | undefined {
  if (depth > limit) return
  const value = strip(node)
  const next = (item: Node) => staticHandle(item, depth + 1)
  if (Node.isNewExpression(value)) return isMongoClientClass(value.getExpression()) ? 'client' : undefined
  if (Node.isCallExpression(value)) {
    const callee = strip(value.getExpression())
    if (Node.isPropertyAccessExpression(callee)) {
      const base = callee.getExpression()
      const name = callee.getName()
      if (name === 'connect' && (isMongoClientClass(base) || next(base) === 'client')) return 'client'
      if (name === 'db' && next(base) === 'client') return 'db'
      if (name === 'collection' && (next(base) === 'db' || mongooseConnection(base))) return 'collection'
      if (name === 'getClient' && mongooseConnection(base)) return 'client'
      return
    }
    const returns = returnsOf(value)
    return returns && all(returns, next)
  }
  if (Node.isPropertyAccessExpression(value)) {
    if (value.getName() === 'db' && mongooseConnection(value.getExpression())) return 'db'
    if (isGlobal(value.getExpression())) return all(globalAssignments(value.getProject(), value.getName()), next)
    return
  }
  if (!Node.isIdentifier(value)) return
  // In `{ client, db }` the name stands for the variable, not the property.
  const parent = value.getParent()
  const declaration = Node.isShorthandPropertyAssignment(parent) && parent.getNameNode() === value
    ? parent.getValueSymbol()?.getDeclarations()[0] : definition(value)
  if (declaration && Node.isExportAssignment(declaration)) return next(declaration.getExpression())
  if (declaration && Node.isBindingElement(declaration)) {
    const pattern = declaration.getParent(), variable = pattern?.getParent()
    const init = Node.isObjectBindingPattern(pattern) && Node.isVariableDeclaration(variable) ? variable.getInitializer() : undefined
    const key = declaration.getPropertyNameNode()?.getText() ?? declaration.getName()
    const found = init && property(init, key, depth + 1)
    return found && all(found, next)
  }
  if (!declaration || !Node.isVariableDeclaration(declaration)) return
  const kind = declaration.getFirstAncestorByKind(SyntaxKind.VariableDeclarationList)?.getDeclarationKind()
  if (kind === 'const') {
    const init = declaration.getInitializer()
    return init && next(init)
  }
  return all(assignments(declaration), next)
}

/** The collection name a node statically stands for: `db.collection('posts')`, or a variable holding one. */
const names = new WeakMap<Node, { value: string | undefined }>()
export function collectionOf(node: Node, depth = 0): string | undefined {
  return depth === 0 ? remembered(names, node, () => findCollection(node, 0)) : findCollection(node, depth)
}

function findCollection(node: Node, depth: number): string | undefined {
  if (depth > limit) return
  const value = strip(node)
  if (Node.isCallExpression(value)) {
    const callee = strip(value.getExpression())
    const [arg] = value.getArguments()
    if (Node.isPropertyAccessExpression(callee) && callee.getName() === 'collection' && arg && staticHandle(value) === 'collection') return staticString(arg)
    return
  }
  if (!Node.isIdentifier(value)) return
  const declaration = definition(value)
  if (!declaration || !Node.isVariableDeclaration(declaration)) return
  const values = declaration.getFirstAncestorByKind(SyntaxKind.VariableDeclarationList)?.getDeclarationKind() === 'const'
    ? [declaration.getInitializer()].filter((item): item is Expression => !!item) : assignments(declaration)
  const names = new Set(values.map(item => collectionOf(item, depth + 1)))
  return names.size === 1 ? [...names][0] : undefined
}

/** `mongoose.models` or the named `models` import. */
export function modelsObject(node: Node): boolean {
  const value = strip(node)
  if (Node.isPropertyAccessExpression(value) && value.getName() === 'models') return mongooseRoot(value.getExpression())
  const site = mongoSite(value)
  return site?.module === 'mongoose' && site.name === 'models'
}

/**
 * The Mongoose model name a node statically stands for: a defining `model('User', schema)` call, a lookup
 * (`mongoose.model('User')`, `mongoose.models.User`, `connection.model('User')`), `models.User || model(...)`,
 * or a constant, export or import of one.
 */
const models = new WeakMap<Node, { value: string | undefined }>()
export function staticModel(node: Node, depth = 0): string | undefined {
  return depth === 0 ? remembered(models, node, () => findModel(node, 0)) : findModel(node, depth)
}

function findModel(node: Node, depth: number): string | undefined {
  if (depth > limit) return
  const value = strip(node)
  const defined = modelCall(value)
  if (defined) return defined.name
  if (Node.isCallExpression(value)) {
    const callee = strip(value.getExpression())
    const [first] = value.getArguments()
    const isModel = mongooseName(callee, 'model') || (Node.isPropertyAccessExpression(callee) && callee.getName() === 'model' && mongooseConnection(callee.getExpression()))
    return isModel && first && value.getArguments().length === 1 ? staticString(first) : undefined
  }
  if (Node.isPropertyAccessExpression(value) && modelsObject(value.getExpression())) return value.getName()
  if (Node.isElementAccessExpression(value) && modelsObject(value.getExpression())) {
    const key = value.getArgumentExpression()
    return key && staticString(key)
  }
  if (Node.isBinaryExpression(value) && [SyntaxKind.BarBarToken, SyntaxKind.QuestionQuestionToken].includes(value.getOperatorToken().getKind())) {
    const left = staticModel(value.getLeft(), depth + 1), right = staticModel(value.getRight(), depth + 1)
    return left && left === right ? left : undefined
  }
  if (!Node.isIdentifier(value)) return
  const declaration = definition(value)
  if (declaration && Node.isExportAssignment(declaration)) return staticModel(declaration.getExpression(), depth + 1)
  if (declaration && Node.isVariableDeclaration(declaration) && declaration.getFirstAncestorByKind(SyntaxKind.VariableDeclarationList)?.getDeclarationKind() === 'const') {
    const init = declaration.getInitializer()
    return init && staticModel(init, depth + 1)
  }
}
