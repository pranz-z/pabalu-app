import { Node, SyntaxKind, type Project } from 'ts-morph'
import { annotatedTransaction, prismaModule } from '../project/prisma.js'
import { annotatedClient, factoryReference, usesSupabase } from '../project/supabase.js'
import { importedFactory } from '../project/supabase.js'
import { sqlFactory, typeormFactory } from '../project/stack.js'
import { isSequelizeConstruct } from '../sequelize/models.js'
import { queryFactory } from '../querybuilder/modules.js'
import { drizzleFactory } from '../drizzle/client.js'
import { firestoreFactoryCall } from '../firestore/client.js'
import { modelsObject, staticHandle, staticModel } from '../mongodb/handles.js'
import { mongooseConnection, mongooseName } from '../mongodb/modules.js'
import { chainMethods } from '../analysis/supabase-methods.js'
import { accessedKey, bindingSource, functionNode, importSite, isWriteOperator, references, staticKey, unwrap } from '../project/syntax.js'

/**
 * Nodes one reference sweep or callback search may visit before it gives up and reports that it may
 * reach the database. Largest measured: 40,393 and 36,063, both on Pabalu's own source.
 */
export const sweepLimit = 100_000

export interface OriginOptions {
  /** Nodes one capability search may visit before it gives up and assumes a capability. */
  searchLimit?: number
  /** Skip nodes an earlier search of the same feature proved can't reach a capability. */
  reuse?: boolean
  /** MongoDB was detected: Mongoose models and driver handles are capabilities. */
  mongodb?: boolean
  sql?: boolean
  typeorm?: boolean
  /** Sequelize models: a model class, a `define` call or a `new Sequelize` is a capability. */
  sequelize?: import('../sequelize/models.js').SequelizeCatalog
  /** Knex or Kysely was detected: their clients are capabilities. */
  querybuilder?: boolean
  /** Koa was detected: `ctx.body = …` sets the response, so it is not a member other code reads by name. */
  koa?: boolean
}

const koaResponse = new Set(['body', 'status', 'type', 'length', 'message', 'etag', 'lastModified'])

/** `ctx.body = …` or `ctx.state.user = …` on a function parameter: the Koa response, or what a middleware hands on in the context. */
function koaContext(receiver: Node, key: string) {
  const parameter = (node: Node) => Node.isIdentifier(node) && references(node).some(decl => Node.isParameterDeclaration(decl))
  if (koaResponse.has(key) && parameter(receiver)) return true
  return Node.isPropertyAccessExpression(receiver) && receiver.getName() === 'state' && parameter(receiver.getExpression())
}

export function buildOrigins(project: Project, generated: ReadonlySet<string>, { searchLimit = 30_000, reuse = true, mongodb = false, sql = false, typeorm = false, sequelize, querybuilder = false, koa = false }: OriginOptions = {}) {
  const assignments = new Map<Node, Node[]>()
  const argumentsByParameter = new Map<Node, {call:Node; argument:Node}[]>()
  const members = new Map<string, Node[]>()
  const propertyWrites = new Map<Node, Node[]>()
  const returns = new Map<Node, Node[]>()
  const transactionParameters = new Set<Node>()
  const calls: (import('ts-morph').CallExpression | import('ts-morph').NewExpression)[] = []
  const supabase = usesSupabase(project)

  function candidates(target: Node, seen = new Set<Node>(), inScope: (call: Node) => boolean = () => true): Node[] {
    target = unwrap(target)
    if (seen.has(target) || seen.size >= 200) return []
    seen.add(target)
    if (functionNode(target)) return [target]
    if (Node.isClassDeclaration(target) || Node.isClassExpression(target)) return target.getConstructors().filter(ctor => !!ctor.getBody())
    if (Node.isVariableDeclaration(target) && target.getInitializer()) return candidates(target.getInitializerOrThrow(),seen,inScope)
    if (Node.isConditionalExpression(target)) return [target.getWhenTrue(),target.getWhenFalse()].flatMap(node => candidates(node,seen,inScope))
    return [...references(target),...(assignments.get(target) ?? []),...argumentsFor(target,inScope)]
      .flatMap(declaration => candidates(declaration,seen,inScope))
  }

  function argumentsFor(parameter: Node, inScope: (call: Node) => boolean) {
    return (argumentsByParameter.get(parameter) ?? []).filter(({call}) => inScope(call)).map(({argument}) => argument)
  }

  for (const source of project.getSourceFiles()) {
    if (source.isDeclarationFile()) continue
    source.forEachDescendant(node => {
      if (Node.isReturnStatement(node)) {
        const value = node.getExpression()
        const fn = node.getFirstAncestor(ancestor => !!functionNode(ancestor))
        if (fn && value) returns.set(fn, [...(returns.get(fn) ?? []), value])
      }
      if (Node.isCallExpression(node) || Node.isNewExpression(node)) calls.push(node)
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
        const response = koa && name !== undefined && koaContext(lhs.getExpression(), name)
        if (name && !response && (lhs.getExpression().getText() === 'globalThis' || !references(lhs).length)) {
          const key = lhs.getExpression().getText() === 'globalThis' ? 'globalThis.' + name : name
          members.set(key, [...(members.get(key) ?? []), value])
        }
      }
    })
  }

  // Collect assignments before resolving call targets, including aliases in other modules.
  for (const call of calls) {
    for (const candidate of candidates(call.getExpression())) {
      functionNode(candidate)?.getParameters().forEach((parameter,index) => {
        const argument = call.getArguments()[index]
        if (!argument) return
        const values = argumentsByParameter.get(parameter) ?? []
        values.push({call,argument})
        argumentsByParameter.set(parameter,values)
      })
    }
  }

  // What a node is on its own (a client factory, a model, a transaction parameter) is the same for every
  // entry, and large projects ask it about the same nodes once per feature.
  const starts = new WeakMap<Node, boolean>()
  function startsCapability(node: Node) {
    let known = starts.get(node)
    if (known === undefined) starts.set(node, known = isStart(node))
    return known
  }
  function isStart(node: Node): boolean {
    if (supabase && Node.isParameterDeclaration(node) && annotatedClient(node)) return true
    if (Node.isCallExpression(node) && importedFactory(node.getExpression(),drizzleFactory)) return true
    if (firestoreFactoryCall(node)) return true
    if (typeorm && (Node.isCallExpression(node) || Node.isNewExpression(node)) && importedFactory(node.getExpression(), (module, name) => module === 'typeorm' && !!typeormFactory(module, name))) return true
    if (sequelize && (sequelize.classes.has(node) || sequelize.defines.has(node) || isSequelizeConstruct(node))) return true
    if (sql && (Node.isCallExpression(node) || Node.isNewExpression(node)) && importedFactory(node.getExpression(), sqlFactory)) return true
    if (querybuilder && (Node.isCallExpression(node) || Node.isNewExpression(node)) && importedFactory(node.getExpression(), (module, name) => !!queryFactory(module, name, Node.isNewExpression(node)))) return true
    if (mongodb && (Node.isCallExpression(node) || Node.isNewExpression(node) || Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node)) &&
      (staticModel(node) !== undefined || staticHandle(node) !== undefined || mongooseConnection(node) || mongooseLookup(node))) return true
    if (supabase && (Node.isCallExpression(node) || Node.isNewExpression(node)) && factoryReference(node.getExpression())) return true
    if (Node.isParameterDeclaration(node) &&
        (transactionParameters.has(node) || annotatedTransaction(node,generated))) return true
    return false
  }

  function returnedValues(candidate: Node) {
    const body = functionNode(candidate)?.getBody()
    return body && !Node.isBlock(body) ? [body] : returns.get(candidate) ?? []
  }

  function forEntry(inScope: (call: Node) => boolean, queryResults: ReadonlySet<Node>) {
    const directCapabilities = new WeakMap<Node, boolean>()
    const containedCapabilities = new WeakMap<Node, boolean>()

    function capability(start: Node, contents = false) {
      const cache = contents ? containedCapabilities : directCapabilities
      const known = cache.get(start)
      if (known !== undefined) return known
      const found = traceCapability(start,contents)
      cache.set(start,found)
      return found
    }

    // Nodes a finished search proved can't reach a capability, per contents flag. Within one entry every
    // input to a search is fixed, so their answer holds for any later search, however much lies below them.
    const cleared = [new Set<Node>(), new Set<Node>()]
    // Nodes on the way to a capability, per contents flag.
    const reaching = [new Set<Node>(), new Set<Node>()]
    const stats = { skipped: 0 }

    function traceCapability(start: Node, contents: boolean) {
      const answer = ({ found, gaveUp }: { found: boolean; gaveUp?: boolean }) => found || !!gaveUp
      if (!reuse) return answer(search(start, contents))
      const known = cleared[contents ? 1 : 0]
      const positive = reaching[contents ? 1 : 0]
      const result = search(start, contents, node => {
        if (!known.has(node)) return false
        stats.skipped++
        return true
      }, node => positive.has(node))
      if (result.found) {
        const nodes = [...result.seen]
        for (const at of pathToLast(result.from)) positive.add(nodes[at])
      } else if (!result.gaveUp) for (const node of result.seen) known.add(node)
      return answer(result)
    }

    function search(start: Node, contents: boolean, skip: (node: Node) => boolean = () => false, reaches: (node: Node) => boolean = () => false): Searched & { gaveUp?: boolean } {
      const seen = new Set<Node>()
      const pending = [start]
      // The visited node that led to each pending one, and to each visited one.
      const sources = [-1]
      const from: number[] = []
      while (pending.length && seen.size < searchLimit) {
        // Whatever the last visited node added is still without a source.
        while (sources.length < pending.length) sources.push(from.length - 1)
        const source = sources.pop()!
        let node = unwrap(pending.pop()!)
        if (seen.has(node) || skip(node)) continue
        seen.add(node)
        from.push(source)
        if (reaches(node)) return { found: true, seen, from }
        // Awaiting a builder gives its result. The builder itself is a capability.
        const awaited = Node.isAwaitExpression(node)
        if (Node.isAwaitExpression(node)) node = unwrap(node.getExpression())
        if (startsCapability(node)) return { found: true, seen, from }
        if (Node.isNewExpression(node)) {
          const target = node.getExpression()
          const imported = importSite(target)
          if (imported?.name === 'PrismaClient' && prismaModule(target,imported.module,generated)) return { found: true, seen, from }
          if (!imported && /(?:^|\.)PrismaClient$/.test(target.getText()) && !references(target).length) return { found: true, seen, from }
          pending.push(...references(target).filter(decl => Node.isVariableDeclaration(decl)))
          if (contents) pending.push(...node.getArguments(), ...references(target))
        } else if (Node.isCallExpression(node)) {
          const target = unwrap(node.getExpression())
          const name = accessedKey(target)
          if (name === '$extends' && (Node.isPropertyAccessExpression(target) || Node.isElementAccessExpression(target))) pending.push(target.getExpression())
          else {
            if (supabase && !awaited && name && chainMethods.has(name) && (Node.isPropertyAccessExpression(target) || Node.isElementAccessExpression(target))) {
              pending.push(target.getExpression())
            }
            const local = candidates(target,new Set(),inScope)
            for (const candidate of local) pending.push(...returnedValues(candidate))
            if (contents && !queryResults.has(node)) pending.push(...node.getArguments())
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
        pending.push(...(assignments.get(node) ?? []), ...argumentsFor(node,inScope))
        if (contents) pending.push(...(propertyWrites.get(node) ?? []))
      }
      return { found: false, seen, from, gaveUp: pending.length > 0 }
    }

    // States a finished search proved can't reach a capability, per unreachable set. Within one entry
    // every input to a search is fixed, so a later search can skip them and still get the same answer.
    // `reaching` holds the opposite: states on the way to a capability. Meeting one answers the search.
    interface Known { values: Set<Node>; bodies: Set<Node>; reaching: { values: Set<Node>; bodies: Set<Node> } }
    const settled = new WeakMap<ReadonlySet<Node>, Known>()

    function reachesThroughCallback(start: Node, unreachable: ReadonlySet<Node>) {
      let known = settled.get(unreachable)
      if (!known) settled.set(unreachable, known = { values: new Set(), bodies: new Set(), reaching: { values: new Set(), bodies: new Set() } })
      const values = new Set<Node>()
      const bodies = new Set<Node>()
      const { reaching } = known
      // Every state visited, with the one that led to it: a state always comes after its parent.
      const trail: { node: Node; executing: boolean; from: number }[] = []
      const found = () => {
        for (const at of pathToLast(trail.map(state => state.from))) (trail[at].executing ? reaching.bodies : reaching.values).add(trail[at].node)
        return true
      }
      const queue: { node: Node; executing: boolean; from: number }[] = [{node:start,executing:false,from:-1}]
      while (queue.length && values.size + bodies.size < sweepLimit) {
        const item = queue.pop()!
        const { executing } = item
        const node = unwrap(item.node)
        if (!executing && unreachable.has(node) && !functionNode(node)) continue
        const visited = executing ? bodies : values
        if (visited.has(node) || (executing ? known.bodies : known.values).has(node)) continue
        visited.add(node)
        const from = trail.push({node,executing,from:item.from}) - 1
        if ((executing ? reaching.bodies : reaching.values).has(node)) return found()
        const enqueue = (value: Node, execute = executing) => queue.push({node:value,executing:execute,from})
        const fn = functionNode(node)
        if (fn) {
          const body = fn.getBody()
          if (body) {
            if (!Node.isBlock(body) && capability(body,true)) return found()
            enqueue(body,true)
          }
          continue
        }
        if (Node.isCallExpression(node) || Node.isTaggedTemplateExpression(node) || Node.isNewExpression(node)) {
          const target = Node.isTaggedTemplateExpression(node) ? node.getTag() : node.getExpression()
          const args = Node.isTaggedTemplateExpression(node) ? [node.getTemplate()] : node.getArguments()
          if (executing) {
            if (capability(target) || args.some(arg => capability(arg,true))) return found()
            enqueue(target)
            for (const arg of args) enqueue(arg)
          } else {
            const local = candidates(target,new Set(),inScope)
            for (const candidate of local) for (const value of returnedValues(candidate)) enqueue(value)
            // Opaque wrappers can return an argument or a value containing it.
            if (!local.length && !queryResults.has(node) && !capability(target)) for (const arg of args) enqueue(arg)
          }
          continue
        }
        if (!executing) {
          if (Node.isConditionalExpression(node)) {
            enqueue(node.getWhenTrue())
            enqueue(node.getWhenFalse())
            continue
          }
          if (Node.isBinaryExpression(node)) {
            const operator = node.getOperatorToken().getKind()
            if ([SyntaxKind.BarBarToken, SyntaxKind.QuestionQuestionToken, SyntaxKind.AmpersandAmpersandToken,
                 SyntaxKind.BarBarEqualsToken, SyntaxKind.QuestionQuestionEqualsToken, SyntaxKind.AmpersandAmpersandEqualsToken].includes(operator)) {
              enqueue(node.getLeft())
              enqueue(node.getRight())
            } else if (operator === SyntaxKind.EqualsToken || operator === SyntaxKind.CommaToken) {
              enqueue(node.getRight())
            }
            continue
          }
          if (Node.isTemplateExpression(node) || Node.isTypeOfExpression(node) || Node.isVoidExpression(node) ||
              Node.isPrefixUnaryExpression(node) || Node.isPostfixUnaryExpression(node) || Node.isDeleteExpression(node)) continue
          if (Node.isElementAccessExpression(node)) {
            for (const declaration of references(node)) enqueue(declaration)
            enqueue(node.getExpression())
            continue
          }
        }
        if (executing && Node.isReturnStatement(node) && node.getExpression() && capability(node.getExpressionOrThrow(),true)) return found()
        if (Node.isIdentifier(node) || Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node)) {
          const decls = references(node).filter(decl => decl.getSourceFile().getFilePath().startsWith('/project/'))
          // Reading an awaited result doesn't send its query again. What the result holds is still followed.
          for (const declaration of decls) enqueue(declaration, executing && !(supabase && awaitedLocal(declaration)))
          if (!executing && Node.isIdentifier(node)) continue
        }
        const binding = bindingSource(node)
        if (binding) enqueue(binding.owner)
        for (const value of [...(assignments.get(node) ?? []), ...argumentsFor(node,inScope)]) enqueue(value)
        for (const value of propertyWrites.get(node) ?? []) enqueue(value)
        node.forEachChild(child => {
          if (Node.isTypeNode(child) || (!executing && Node.isIdentifier(child) &&
            (Node.isVariableDeclaration(node) || Node.isPropertyAssignment(node) || Node.isParameterDeclaration(node) ||
             Node.isPropertyAccessExpression(node)) && node.getNameNode() === child)) return
          enqueue(child)
        })
      }
      // A search cut short by the limit proves nothing.
      if (queue.length) return true
      for (const node of values) known.values.add(node)
      for (const node of bodies) known.bodies.add(node)
      return false
    }

    return { capability, reachesThroughCallback, stats: () => ({ ...stats }) }
  }

  function memberDeclarations(node: Node) {
    const name = accessedKey(node)
    return name ? members.get(name) ?? [] : []
  }

  return { forEntry, assignments, memberDeclarations }
}

/** A search: the nodes it visited, in order, and for each the position of the one that led to it. */
interface Searched { found: boolean; seen: ReadonlySet<Node>; from: readonly number[] }

/** The positions from the start of a search to the last node it visited. */
function pathToLast(from: readonly number[]): number[] {
  const path: number[] = []
  for (let at = from.length - 1; at >= 0; at = from[at]) path.push(at)
  return path
}

function awaitedLocal(declaration: Node) {
  let owner = declaration
  for (let binding = bindingSource(owner); binding && binding.owner !== owner; binding = bindingSource(owner)) owner = binding.owner
  if (!Node.isVariableDeclaration(owner) || !owner.getFirstAncestor(ancestor => !!functionNode(ancestor))) return false
  const init = owner.getInitializer()
  return !!init && Node.isAwaitExpression(unwrap(init))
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

/** A Mongoose model looked up by any name, known or not: `mongoose.model(name)`, `connection.model(name)`, `mongoose.models[name]`. */
function mongooseLookup(node: Node): boolean {
  if (Node.isCallExpression(node)) {
    const callee = unwrap(node.getExpression())
    return mongooseName(callee, 'model') || (Node.isPropertyAccessExpression(callee) && callee.getName() === 'model' && mongooseConnection(callee.getExpression()))
  }
  return (Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node)) && modelsObject(node.getExpression())
}
