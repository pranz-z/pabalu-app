import type { Cause } from '../../shared/causes.js'
import { conditionText } from './teaching.js'
import { Node, SyntaxKind, type Project } from 'ts-morph'
import type { Model, NextEntryKind } from '../../shared/index.js'
import type { Entry } from '../entries/index.js'
import { functionNode, accessedKey, directive, isWriteOperator, references, unwrap } from '../project/syntax.js'
import { joinValues, mergeFrames } from './join.js'
import { Flow } from './flow.js'
import { evaluate } from './expressions.js'
import { execute, sequence } from './statements.js'
import { invoke, member } from './invocations.js'
import { renderResult } from './render.js'
import { observePostgres } from './postgres.js'
import { executeDrizzle, embedded } from '../drizzle/queries.js'
import { executeMongo } from '../mongodb/calls.js'
import { awaitQuery, runsWhenAwaited } from '../querybuilder/client.js'
import { reportUnsent, sendValue, type Query } from './supabase.js'
import type { Catalog } from '../supabase/catalog.js'
import { bindPattern, resolveDeclaration } from './bindings.js'
import { walkServer } from '../server/walk.js'
import { alternatives, capabilities, clone, empty, hasPendingEdge, settle, unknown, type Frame, type Value } from './values.js'

export interface Context {
  drizzle?: ReturnType<typeof import('../drizzle/schema.js').readDrizzleSchema>
  models: Map<string, Model>
  generated: Set<string>
  globals: Map<string, Node[]>
  supabase: Catalog
  postgres?: Catalog
  usesSupabase: boolean
  /** A React Native app: every component runs on the phone, so `useCallback` gives back the function it was handed. */
  mobile?: boolean
  /** Firestore collection paths and the model names they were listed under. */
  firestore?: { paths: Map<string, string> }
  /** MongoDB collections, Mongoose models and the names they are shown under. */
  mongodb?: import('../mongodb/collections.js').MongoContext
  /** MySQL and SQLite catalogs, read from the migrations. */
  /** TypeORM entities, read from `@Entity` classes. */
  typeorm?: import('../typeorm/entities.js').EntityCatalog
  /** Prisma's onDelete for each relation, so a delete can follow what the database does next. */
  prismaActions?: import('../schema/index.js').ReferentialAction[]
  /** Sequelize models and associations. */
  sequelize?: import('../sequelize/models.js').SequelizeCatalog
  sql?: Partial<Record<'mysql' | 'sqlite', import('../sqlmigrations/index.js').SqlCatalog>>
  /** Knex and Kysely tables, read from migrations and Kysely's `DB` type. */
  querybuilder?: import('../querybuilder/schema.js').QueryCatalog
  /** The parameters that stand for a Fastify server, and what is decorated on it. */
  fastify?: import('../server/fastify.js').FastifyInstances
}

function globalAlias(node: Node, seen = new Set<Node>()): boolean {
  node = unwrap(node)
  if (!Node.isIdentifier(node) || seen.has(node) || seen.size >= 12) return false
  seen.add(node)
  if (node.getText() === 'globalThis') return !references(node).some(decl => decl.getSourceFile().getFilePath().startsWith('/project/'))
  return references(node).some(decl => Node.isVariableDeclaration(decl) && !!decl.getInitializer() && globalAlias(decl.getInitializerOrThrow(),seen))
}

export function context(project: Project, models: Model[], generated: Set<string>, supabase: Catalog, usesSupabase: boolean, postgres?: Catalog): Context {
  const globals = new Map<string, Node[]>()
  for (const source of project.getSourceFiles()) {
    source.forEachDescendant(node => {
      if (!Node.isBinaryExpression(node) || !isWriteOperator(node.getOperatorToken().getKind())) return
      const target = node.getLeft()
      if ((!Node.isPropertyAccessExpression(target) && !Node.isElementAccessExpression(target)) ||
          node.getFirstAncestor(ancestor => !!functionNode(ancestor)) || !globalAlias(target.getExpression())) return
      const key = accessedKey(target)
      if (key) globals.set(key, [...(globals.get(key) ?? []), node.getRight()])
    })
  }
  return { models: new Map(models.map(item => [item.name, item])), generated, globals, supabase, usesSupabase, postgres }
}

export class Walker {
  readonly flow = new Flow()
  readonly escapedAssignments = new Set<Node>()
  readonly queryCalls = new Set<Node>()
  readonly renderRoots = new Set<Node>()
  readonly rawSqlCovered = new Set<Node>()
  readonly deferredPostgres = new Map<Node, boolean>()
  usedPostgres = false
  usedSql = false
  usedTypeorm = false
  usedFirestore = false
  usedMongo = false
  /** Above 0 while Mongoose middleware runs: a hook's body is never the entry's, even when it runs after the entry returned. */
  middleware = 0
  usedSequelize = false
  usedQueryBuilder = false
  readonly builtQueries: Query[] = []
  readonly otherInvocations = new Set<Node>()
  readonly externalCalls = new Set<Node>()
  readonly covered = new Set<Node>()
  readonly dependencySources = new Set<import('ts-morph').SourceFile>()
  private readonly tails: Frame[] = []
  private readonly dead = new Set<Node>()
  private readonly reached = new Set<Node>()
  readonly active = new Set<Node>()
  readonly models: Map<string, Model>
  readonly byAccessor = new Map<string, Model>()
  readonly eval = evaluate.bind(null, this)
  readonly exec = execute.bind(null, this)
  readonly sequence = sequence.bind(null, this)
  invoke(target: Value, args: Value[], site: Node, frame: Frame, observe: boolean, receiver?: Value, construct = false) {
    return this.dispatch(site, target, frame, (item, path) => {
      const outcomes = invoke(this, item, args, site, path, observe, receiver, construct)
      return observe ? outcomes.flatMap(outcome => this.observe(outcome,site)) : outcomes
    })
  }

  member(receiver: Value, key: string | undefined, site: Node, frame: Frame) {
    return this.dispatch(site, receiver, frame, (item, path) => member(this, item, key, site, path))
  }

  dispatch(site: Node, value: Value, frame: Frame, run: (item: Value, path: Frame) => Frame[]): Frame[] {
    const items = alternatives(value)
    return this.merge(site, items.flatMap(item => run(item, items.length === 1 ? frame : clone(frame))))
  }
  resolve(node: Node, frame: Frame) {
    this.dependencySources.add(node.getSourceFile())
    return resolveDeclaration(this, node, frame)
  }
  readonly bind = bindPattern.bind(null, this)
  private budget = 30_000
  private depth = 0

  get spent() { return this.budget <= 0 }

  /** Makes sure the next part of a chain has at least this many steps, whatever the parts before it used. */
  allow(steps: number) {
    this.budget = Math.max(this.budget, steps)
  }

  get pageRender() {
    return this.nextEntry === 'page-render' || this.nextEntry === 'layout-render'
  }

  constructor(readonly context: Context, readonly nextEntry?: NextEntryKind) {
    this.models = context.models
    // MongoDB handles come from the pre-pass, so the calls that make them count as followed.
    for (const node of context.mongodb?.setup ?? []) this.covered.add(node)
    for (const model of this.models.values()) if (model.kind !== 'type') {
      this.byAccessor.set(model.name[0].toLowerCase() + model.name.slice(1), model)
    }
  }

  walk(entry: Entry) {
    const id = this.flow.step(entry.site, 'entry', entry.name)!
    const frame: Frame = { kind: 'next', value: empty, env: new Map(), globals: new Map(), objects: new Map(), writes: new Set(), mayWrites: new Set(), predecessors: new Map([[id, {from:id}]]), capture: false, stack: [] }
    const roots = entry.roots.filter(root => !functionNode(root) || !!functionNode(root)?.getBody())
    if (!roots.length) {
      this.report(entry.site, 'call.unresolved', 'Unresolved entry ' + entry.name, frame)
      return
    }
    const paths = entry.server ? walkServer(this, entry, entry.server, frame) : this.merge(entry.site, roots.flatMap(root => {
      const start = clone(frame)
      const targets = Node.isExportAssignment(root) ? this.eval(root.getExpression(), start) : this.resolve(root, start)
      return targets.flatMap(path => {
        if (path.kind !== 'next') return [path]
        return this.dispatch(entry.site,path.value,path,(target,start) => {
          if (target.kind !== 'fn' && !(target.kind === 'external' && target.auth?.key === 'handlers')) {
            this.report(entry.site, 'call.unresolved', 'Unresolved entry callable ' + entry.name,start)
            return [start]
          }
          if (this.nextEntry && target.kind === 'fn' && directive(target.node.getSourceFile(), 'use client')) return [start]
          const args: Value[] = []
          if (this.nextEntry) {
            const layout = entry.file.split('/').at(-1)?.startsWith('layout.')
            const props = new Map([['params', unknown]])
            if (!layout) props.set('searchParams', unknown)
            if (this.nextEntry === 'layout-render') props.set('children', unknown)
            args.push({ kind: 'object', props, open: this.nextEntry === 'layout-render' })
            if (this.nextEntry === 'metadata') args.push(unknown)
          }
          return this.invoke(target,args,entry.site,start,true).flatMap(result => this.pageRender ? renderResult(this, result, entry.site) : [result]).map(result => {
            if (result.kind === 'next' && hasPendingEdge(result)) this.flow.step(root.getLastToken() ?? root,'stop','complete',result)
            return result
          })
        })
      })
    }))
    for (const path of paths) {
      if (this.context.drizzle && embedded(path.value,path).length) this.report(entry.site, 'query.sent', 'Drizzle query may run elsewhere',path)
      if (path.kind === 'next' && capabilities(path.value,path)) this.report(entry.site, 'client.escapes', 'Entry result may expose a Prisma client or capability',path)
    }
    reportUnsent(this)
    for (const [site, observed] of this.deferredPostgres) {
      if (!observed) this.report(site, 'query.sent', "Pabalu couldn't verify that this Neon HTTP query was sent")
    }
    this.flow.finish(paths,this.tails)
  }

  observe(frame: Frame, site?: Node): Frame[] {
    if (frame.kind !== 'next') return [frame]
    if (this.builtQueries.length) return sendValue(this, frame).flatMap(path => {
      if (path.kind !== 'next') return [path]
      // A promise can also resolve to a builder, which is then sent.
      return this.unwrapPromises(path,site).flatMap(done => done.kind === 'next' ? sendValue(this, done) : [done])
    })
    return this.unwrapPromises(frame,site)
  }

  private unwrapPromises(frame: Frame, site?: Node): Frame[] {
    const items = alternatives(frame.value)
    return items.flatMap(value => {
      const path = items.length === 1 ? frame : clone(frame)
      const execution = site && (Node.isCallExpression(site) || Node.isAwaitExpression(site)) ? site : undefined
      if (value.kind === 'drizzle-query') return executeDrizzle(this,value,path,execution)
      if (value.kind === 'mongo-query') return executeMongo(this,value,path,execution)
      if (value.kind === 'postgres-query') return observePostgres(this, value, path)
      if (runsWhenAwaited(value)) return awaitQuery(this, value, path, execution)
      if (value.kind !== 'promise') return [settle(path,value)]
      const outcome: Frame = { ...path, kind:value.terminator ? 'terminate' : value.rejected ? 'throw' : 'next',
        label:value.terminator, value:value.value, writes:new Set([...frame.writes,...value.writes]) }
      if (outcome.kind === 'next' && outcome.value.kind === 'drizzle-query') return executeDrizzle(this,outcome.value,outcome,execution)
      if (outcome.kind === 'next' && outcome.value.kind === 'mongo-query') return executeMongo(this,outcome.value,outcome,execution)
      if (outcome.kind === 'next' && runsWhenAwaited(outcome.value)) return awaitQuery(this, outcome.value, outcome, execution)
      return outcome.kind === 'next' && outcome.value.kind === 'postgres-query'
        ? observePostgres(this, outcome.value, outcome) : [outcome]
    })
  }

  visit(site: Node, frame: Frame, run: () => Frame[]): Frame[] {
    this.dependencySources.add(site.getSourceFile())
    this.reached.add(site)
    if (this.budget-- <= 0 || this.depth >= 110) {
      this.report(site, 'scan.limit', 'Precise analysis limit may reach additional effects', frame)
      return [{ ...frame, value: unknown }]
    }
    this.depth++
    try {
      return this.merge(site, run())
    } finally {
      this.depth--
    }
  }

  merge(site: Node, paths: Frame[]): Frame[] {
    return mergeFrames(paths, path => this.report(site, 'value.hidden', 'Value alternatives may hide additional effects', path))
  }

  markDead(node: Node) {
    this.dead.add(node)
  }

  get queryResults() {
    return new Set([...this.queryCalls].filter(site => !this.otherInvocations.has(site)))
  }

  get unreachable() {
    const unreachable = new Set<Node>()
    for (const root of this.dead) {
      if (this.reached.has(root)) continue
      unreachable.add(root)
      root.forEachDescendant((node, traversal) => {
        if (this.reached.has(node)) traversal.skip()
        else unreachable.add(node)
      })
    }
    return unreachable
  }

  report(node: Node, cause: Cause, reason: string, frame?: Frame) {
    // Use database-neutral wording for projects with non-Prisma clients.
    const text = (this.context.usesSupabase || this.context.postgres || this.context.drizzle || this.context.firestore || this.context.mongodb || this.context.sql || this.context.typeorm || this.context.sequelize) && !this.models.size ? reason.replace(/\bPrisma\b/g, 'database') : reason
    const id = this.flow.step(node, 'unknown', text, frame)
    const unknown = this.flow.unknownByNodeId.get(id)
    // The first reason at a call is the one shown, so its cause is the one kept.
    if (unknown) unknown.cause ??= cause
    return id
  }

  reportData(node: Node, cause: Cause, reason: string, frame?: Frame) {
    const id = this.report(node, cause, reason, frame)
    const unknown = this.flow.unknownByNodeId.get(id)
    if (unknown) unknown.dataReach = true
  }

  /** Keeps the entry's last statement's outcomes when every one redirects; gives the paths that go on. */
  recordTail(paths: Frame[]): Frame[] {
    const pending = (path: Frame) => alternatives(path.value).some(value => value.kind === 'mongo-query')
    const outcomes: Frame[] = [], forward: Frame[] = []
    for (const path of paths) {
      if (path.kind !== 'return') {
        outcomes.push(path)
        forward.push(path)
      } else if (!pending(path)) {
        outcomes.push(...this.observe({...path,kind:'next'}))
        forward.push(path)
      } else {
        // A returned MongoDB query runs here, once: its middleware can redirect, and what it gives goes on instead of the query, so it isn't run again.
        const ran = this.observe({...path,kind:'next'})
        outcomes.push(...ran)
        forward.push(...ran.map(done => done.kind === 'next' ? {...done,kind:'return' as const} : done))
      }
    }
    if (outcomes.length && outcomes.every(path => path.kind === 'terminate' && path.label === 'redirect')) this.tails.push(...outcomes)
    return forward
  }

  terminate(node: Node, frame: Frame, name: string, stopTarget?: string) {
    const text = node.getText()
    this.flow.step(node, 'stop', name + (text.includes('(') ? text.slice(text.indexOf('(')) : '()'), frame, { stopTarget })
    return { ...frame, kind:'terminate' as const, label:name === 'permanentRedirect' ? 'redirect' : name }
  }

  stop(node: Node, frame: Frame, text = node.getText(), call?: import('../../shared/index.js').FlowNode['call']) {
    this.flow.step(node, 'stop', text, frame, { call })
    return { ...frame, kind: 'throw' as const }
  }

  branch(node: Node, frame: Frame, yes: boolean | undefined, truthy: (path: Frame) => Frame[], falsy: (path: Frame) => Frame[], checkMode?: import('../../shared/index.js').FlowNode['checkMode']) {
    this.flow.step(node, 'check', conditionText(node), frame, { checkMode })
    return this.merge(node, [
      ...(yes !== false ? truthy(clone(frame, { edge: 'true' })) : []),
      ...(yes !== true ? falsy(clone(frame, { edge: 'false' })) : []),
    ])
  }

  list(nodes: Node[], frame: Frame): { frame: Frame; values: Value[]; open: boolean }[] {
    let active = [{ frame, values: [] as Value[], open: false }]
    for (const node of nodes) {
      const spread = Node.isSpreadElement(node)
      const next = active.flatMap(item => item.frame.kind !== 'next' ? [item] : this.eval(spread ? node.getExpression() : node, item.frame).map(path => {
        if (!spread) return { ...item, frame:path, values:[...item.values,path.value] }
        const variants = alternatives(path.value)
        const first = variants[0]
        if (first.kind === 'array' && variants.every((value): value is Extract<Value,{kind:'array'}> =>
          value.kind === 'array' && !value.open && value.entries.length === first.entries.length)) {
          const entries = first.entries.map((_,index) => joinValues(variants.map(value => value.entries[index]),
            () => this.report(node, 'value.hidden', 'Spread arguments may hide additional values',path)))
          return { ...item, frame:path, values:[...item.values,...entries] }
        }
        const known = first.kind === 'array' && variants.length === 1 ? first.entries : [path.value]
        return { frame:path, values:[...item.values,...known], open:true }
      }))
      const continuing = next.find(item => item.frame.kind === 'next')
      const stopped = this.merge(node, next.filter(item => item.frame.kind !== 'next').map(item => item.frame))
      active = [...(continuing ? [continuing] : []), ...stopped.map(frame => ({frame, values:[], open:false}))]
    }
    return active
  }
}
