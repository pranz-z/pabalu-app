import type { CauseCode } from '../../shared/causes.js'
import type { Node } from 'ts-morph'
import { location } from '../project/compiler.js'
import { typeormFactory, typeormHelper } from '../project/stack.js'
import { cascades } from '../typeorm/entities.js'
import { alternatives, capabilities, clone, data, external, promise, properties, settle, type Frame, type Value } from './values.js'
import type { Walker } from './walker.js'

type Orm = Extract<Value, { kind: 'typeorm' }>
type Builder = NonNullable<Orm['qb']>

const reads = new Set(['find', 'findBy', 'findAndCount', 'findAndCountBy', 'findOne', 'findOneBy', 'findOneOrFail', 'findOneByOrFail', 'count', 'countBy', 'exist', 'exists', 'existsBy', 'sum', 'average', 'minimum', 'maximum', 'stream'])
const writes: Record<string, 'create' | 'update' | 'delete' | 'upsert'> = {
  save: 'upsert', insert: 'create', update: 'update', upsert: 'upsert', delete: 'delete', remove: 'delete', clear: 'delete',
  softDelete: 'update', softRemove: 'update', restore: 'update', recover: 'update', increment: 'update', decrement: 'update',
}
const harmless = new Set(['create', 'merge', 'preload', 'hasId', 'getId', 'initialize', 'destroy', 'close', 'connect', 'isConnected', 'getMetadata', 'hasMetadata', 'createEntityManager', 'release', 'buildMetadatas'])
const chain = new Set(['select', 'addSelect', 'where', 'andWhere', 'orWhere', 'orderBy', 'addOrderBy', 'groupBy', 'addGroupBy', 'having', 'andHaving', 'orHaving', 'limit', 'take', 'skip', 'offset',
  'setParameter', 'setParameters', 'distinct', 'cache', 'withDeleted', 'setLock', 'comment', 'useTransaction', 'orIgnore', 'orUpdate', 'orIgnore', 'returning', 'values', 'set', 'setFindOptions',
  'whereInIds', 'andWhereInIds', 'orWhereInIds', 'setOnLocked', 'maxExecutionTime', 'printSql', 'alias', 'leftJoinAndMapOne', 'leftJoinAndMapMany', 'loadAllRelationIds', 'addCommonTableExpression', 'updateEntity'])
const executors = new Set(['getMany', 'getOne', 'getOneOrFail', 'getRawMany', 'getRawOne', 'getCount', 'getManyAndCount', 'getExists', 'getRawAndEntities', 'stream', 'execute'])
const joins = new Set(['innerJoin', 'leftJoin', 'innerJoinAndSelect', 'leftJoinAndSelect'])
const quiet = new Set(['getQuery', 'getSql', 'getQueryAndParameters', 'getParameters', 'clone', 'expressionMap', 'subQuery'])
const callbackReason = "Pabalu doesn't follow TypeORM callbacks, which may run more effects"
const cascadeReason = 'A TypeORM relation has cascade set, so this may write the related tables'

const hasFunction = (args: Value[]) => args.some(arg => alternatives(arg).some(item => item.kind === 'fn'))
const asPromise = (frame: Frame, value: Value) => settle(frame, promise(frame, value))

/** A call or `new` of `DataSource`, or one of the older connection functions. */
export function typeormConstruct(walk: Walker, target: Extract<Value, { kind: 'external' }>, args: Value[], site: Node, frame: Frame, construct: boolean): Frame[] | undefined {
  if (target.module === 'typeorm' && typeormHelper(target.name) && !construct) {
    walk.covered.add(site)
    return [settle(frame, data)]
  }
  const factory = typeormFactory(target.module, target.name, construct)
  if (!factory) return
  walk.covered.add(site)
  if (args.some(arg => capabilities(arg, frame))) walk.reportData(site, 'client.escapes', 'TypeORM options may use another data capability', frame)
  const source: Orm = { kind: 'typeorm', role: factory === 'source' ? 'source' : 'manager' }
  return [factory === 'connection' ? asPromise(frame, { ...source, role: 'source' }) : settle(frame, source)]
}

/** `source.manager` and `repository.manager`. */
export function typeormMember(walk: Walker, base: Orm, key: string, site: Node, frame: Frame): Frame[] | undefined {
  if (key === 'manager' && (base.role === 'source' || base.role === 'repo')) {
    walk.covered.add(site)
    return [settle(frame, { kind: 'typeorm', role: 'manager' })]
  }
  if (key === 'isInitialized' || key === 'options' || key === 'name' || key === 'target' || key === 'metadata') {
    walk.covered.add(site)
    return [settle(frame, data)]
  }
}

/** An entity argument: a class decorated with `@Entity`, or its name as a string. */
export function entityOf(walk: Walker, value: Value | undefined): string | undefined {
  const [one, ...more] = value ? alternatives(value) : []
  if (!one || more.length) return
  const catalog = walk.context.typeorm
  if (one.kind === 'class') return catalog?.entities.get(one.node)
  if (one.kind === 'primitive' && typeof one.value === 'string') return catalog?.models.some(model => model.name === one.value) ? one.value : undefined
}

/** Names inside `relations: [...]` or `relations: { a: { b: true } }`, as dotted paths. Undefined when they can't be read. */
function relationPaths(value: Value | undefined, frame: Frame, prefix = ''): string[] | undefined {
  const [item, ...more] = value ? alternatives(value) : []
  if (!item || more.length) return
  if (item.kind === 'primitive' && typeof item.value === 'string') return [prefix + item.value]
  if (item.kind === 'array' && !item.open) {
    const found = item.entries.map(entry => relationPaths(entry, frame, prefix))
    return found.some(entry => !entry) ? undefined : found.flat() as string[]
  }
  if (item.kind === 'object') {
    const paths: string[] = []
    for (const [key, inner] of properties(item, frame)) {
      const [flag, ...rest] = alternatives(inner)
      if (rest.length || !flag) return
      if (flag.kind === 'primitive' && flag.value === false) continue
      if (flag.kind === 'primitive' && flag.value === true) paths.push(prefix + key)
      else if (flag.kind === 'object') {
        paths.push(prefix + key)
        const nested = relationPaths(flag, frame, prefix + key + '.')
        if (!nested) return
        paths.push(...nested)
      } else return
    }
    return paths
  }
}

/** Follows a dotted relation path from an entity to the models it reaches. */
function reachedBy(walk: Walker, entity: string, path: string): string[] | undefined {
  const found: string[] = []
  let current = entity
  for (const part of path.split('.')) {
    const link = walk.context.typeorm?.links.find(item => item.from === current && item.field === part)
    if (!link) return
    found.push(link.to)
    current = link.to
  }
  return found
}

/** What a find-style call reads besides its own model: eager relations, `relations`, and relation keys in `where`. */
function extraReads(walk: Walker, entity: string, options: Value | undefined, site: Node, frame: Frame, byWhere = false): string[] {
  const models = new Set<string>()
  const eager = (name: string, seen = new Set<string>()) => {
    for (const link of walk.context.typeorm?.links ?? []) {
      if (link.from === name && link.eager && !seen.has(link.to)) { seen.add(link.to); models.add(link.to); eager(link.to, seen) }
    }
  }
  eager(entity)
  if (byWhere) {
    for (const key of whereKeys(options, frame)) {
      const link = walk.context.typeorm?.links.find(item => item.from === entity && item.field === key)
      if (link) models.add(link.to)
    }
    return [...models]
  }
  const [one] = options ? alternatives(options) : []
  if (one?.kind === 'object') {
    const given = properties(one, frame)
    if (given.has('join')) walk.reportData(site, 'typeorm.call', "Pabalu doesn't follow the TypeORM join option", frame)
    const wanted = given.get('relations')
    if (wanted) {
      const paths = relationPaths(wanted, frame)
      if (!paths) walk.reportData(site, 'typeorm.call', "Pabalu couldn't resolve the TypeORM relations", frame)
      else for (const path of paths) {
        const reached = reachedBy(walk, entity, path)
        if (reached) reached.forEach(model => models.add(model))
        else walk.reportData(site, 'typeorm.entity', 'TypeORM relation ' + path + " isn't on " + entity, frame)
      }
    }
    for (const key of whereKeys(given.get('where'), frame)) {
      const link = walk.context.typeorm?.links.find(item => item.from === entity && item.field === key)
      if (link) models.add(link.to)
    }
  } else if (options && !(one?.kind === 'primitive' || one?.kind === 'external' || !one)) {
    walk.reportData(site, 'typeorm.call', "Pabalu couldn't resolve the TypeORM find options", frame)
  }
  // Eager relations load for every entity a find brings in, not just the first.
  for (const model of [...models]) eager(model)
  return [...models]
}

function whereKeys(value: Value | undefined, frame: Frame): string[] {
  const keys: string[] = []
  for (const item of value ? alternatives(value) : []) {
    if (item.kind === 'object') keys.push(...properties(item, frame).keys())
    else if (item.kind === 'array') for (const entry of item.entries) keys.push(...whereKeys(entry, frame))
  }
  return keys
}

function record(walk: Walker, models: { read?: string[]; write?: { model: string; op: 'create' | 'update' | 'delete' | 'upsert' }[]; cascade?: string[] }, site: Node, frame: Frame, returned: Frame[] | 'promise') {
  for (const model of models.read ?? []) walk.flow.read(site, model, 'select', frame)
  for (const { model, op } of models.write ?? []) walk.flow.write(site, model, op, frame)
  for (const model of models.cascade ?? []) walk.flow.write(site, model, 'delete', frame, undefined, { via: 'cascade' })
  const failure = frame.capture && clone(frame, { kind: 'throw', value: external, edge: 'query failed' })
  const paths = failure ? [settle(frame, external), failure] : [settle(frame, external)]
  return returned === 'promise' ? paths.map(path => settle({ ...path, kind: 'next' }, promise(path, external, path.kind === 'throw'))) : paths
}

function unknown(walk: Walker, cause: CauseCode, reason: string, site: Node, frame: Frame): Frame[] {
  walk.reportData(site, cause, reason, frame)
  return [asPromise(frame, external)]
}

function effects(walk: Walker, entity: string, method: string, site: Node, frame: Frame, options: Value | undefined): Frame[] {
  const byWhere = /By$/.test(method)
  const catalog = walk.context.typeorm!
  const cascade = catalog.links.some(link => link.from === entity && link.cascade)
  if (cascade && (method in writes) && method !== 'delete' && method !== 'update') walk.reportData(site, 'typeorm.cascade', cascadeReason, frame)
  if (reads.has(method)) return record(walk, { read: [entity, ...extraReads(walk, entity, options, site, frame, byWhere)] }, site, frame, 'promise')
  const op = writes[method]
  const removes = op === 'delete'
  return record(walk, { write: [{ model: entity, op }], cascade: removes ? cascades(catalog.links, entity) : [] }, site, frame, 'promise')
}

/** A method on a data source, a manager or a repository. */
export function typeormCall(walk: Walker, base: Orm, method: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  walk.covered.add(site)
  walk.usedTypeorm = true
  if (!walk.context.typeorm) return unknown(walk, 'typeorm.no-entities', 'No TypeORM entities were found, so Pabalu cannot check table effects', site, frame)
  if (base.role === 'qb') return builderCall(walk, base, method, args, site, frame)
  if (method === 'query') { walk.rawSqlCovered.add(site); return unknown(walk, 'typeorm.raw-sql', "Pabalu doesn't follow TypeORM raw SQL", site, frame) }
  if (method === 'createQueryBuilder') return createBuilder(walk, base, args, site, frame)
  if (method === 'getRepository' || method === 'getCustomRepository') {
    return walk.dispatch(site, args[0] ?? external, frame, (item, path) => {
      const entity = entityOf(walk, item)
      if (!entity) return unknown(walk, 'typeorm.entity', "Pabalu couldn't resolve the TypeORM entity", site, path)
      return [settle(path, { kind: 'typeorm', role: 'repo', entity })]
    })
  }
  if (method === 'transaction') {
    const body = args.find(arg => alternatives(arg).every(item => item.kind === 'fn'))
    if (!body) return unknown(walk, 'typeorm.call', "Pabalu couldn't resolve the TypeORM transaction body", site, frame)
    return walk.invoke(body, [{ kind: 'typeorm', role: 'manager' }], site, frame, observe).map(path => settle({ ...path, kind: path.kind === 'throw' ? 'throw' : 'next' }, promise(path, path.value, path.kind === 'throw')))
  }
  if (method === 'initialize') return [asPromise(frame, base)]
  if (harmless.has(method)) return [settle(frame, method === 'create' || method === 'merge' || method === 'preload' ? data : external)]
  if (!(method in writes) && !reads.has(method)) {
    return unknown(walk, 'typeorm.call', 'Unresolved TypeORM method may read or write data', site, frame)
  }
  if (hasFunction(args)) walk.reportData(site, 'typeorm.callbacks', callbackReason, frame)
  if (base.role === 'repo') return effects(walk, base.entity!, method, site, frame, optionsArg(args, method))
  // A manager (or data source) names the entity in its first argument.
  return walk.dispatch(site, args[0] ?? external, frame, (item, path) => {
    const entity = entityOf(walk, item)
    if (!entity) return unknown(walk, 'typeorm.entity', "Pabalu couldn't resolve the TypeORM entity", site, path)
    return effects(walk, entity, method, site, path, optionsArg(args.slice(1), method))
  })
}

/** Find options are the first argument of find-style repository calls; `findBy`-style calls only take a `where`. */
function optionsArg(args: Value[], method: string): Value | undefined {
  return method === 'count' || /By$/.test(method) || reads.has(method) || method in writes ? args[0] : undefined
}

function createBuilder(walk: Walker, base: Orm, args: Value[], site: Node, frame: Frame): Frame[] {
  const builder = (main: string | undefined, aliases: Record<string, string>, mode: Builder['mode']): Orm => ({ kind: 'typeorm', role: 'qb', qb: { mode, ...(main && { main }), aliases, joined: [] } })
  if (base.role === 'repo') {
    const alias = aliasOf(args[0])
    return [settle(frame, builder(base.entity, alias ? { [alias]: base.entity! } : {}, 'select'))]
  }
  if (!args.length) return [settle(frame, builder(undefined, {}, 'unset'))]
  return walk.dispatch(site, args[0], frame, (item, path) => {
    const entity = entityOf(walk, item)
    if (!entity) return unknown(walk, 'typeorm.entity', "Pabalu couldn't resolve the TypeORM entity", site, path)
    const alias = aliasOf(args[1])
    return [settle(path, builder(entity, alias ? { [alias]: entity } : {}, 'select'))]
  })
}

function aliasOf(value: Value | undefined): string | undefined {
  const [item, ...more] = value ? alternatives(value) : []
  return !more.length && item?.kind === 'primitive' && typeof item.value === 'string' ? item.value : undefined
}

function builderCall(walk: Walker, base: Orm, method: string, args: Value[], site: Node, frame: Frame): Frame[] {
  const qb = base.qb!
  const next = (change: Partial<Builder>): Frame[] => [settle(frame, { ...base, qb: { ...qb, ...change } })]
  if (hasFunction(args)) { walk.reportData(site, 'typeorm.callbacks', callbackReason, frame) }
  if (executors.has(method)) {
    const main = qb.main
    if (!main || qb.mode === 'unset') return unknown(walk, 'typeorm.entity', "Pabalu couldn't resolve the TypeORM query builder's entity", site, frame)
    if (qb.mode === 'select') return record(walk, { read: [main, ...qb.joined] }, site, frame, 'promise')
    if (qb.mode === 'insert') return record(walk, { write: [{ model: main, op: qb.upsert ? 'upsert' : 'create' }] }, site, frame, 'promise')
    if (qb.mode === 'update') return record(walk, { write: [{ model: main, op: 'update' }] }, site, frame, 'promise')
    return record(walk, { write: [{ model: main, op: 'delete' }], cascade: cascades(walk.context.typeorm!.links, main) }, site, frame, 'promise')
  }
  if (method === 'select' || method === 'from') {
    if (method === 'from') {
      return walk.dispatch(site, args[0] ?? external, frame, (item, path) => {
        const entity = entityOf(walk, item)
        if (!entity) return unknown(walk, 'typeorm.entity', "Pabalu couldn't resolve the TypeORM entity", site, path)
        const alias = aliasOf(args[1])
        return [settle(path, { ...base, qb: { ...qb, main: entity, aliases: { ...qb.aliases, ...(alias && { [alias]: entity }) }, mode: qb.mode === 'unset' ? 'select' : qb.mode } })]
      })
    }
    return next({ mode: qb.mode === 'unset' || qb.mode === 'select' ? 'select' : qb.mode })
  }
  if (method === 'insert' || method === 'delete' || method === 'update' || method === 'softDelete' || method === 'restore') {
    const mode = method === 'insert' ? 'insert' : method === 'delete' ? 'delete' : 'update'
    if (method === 'update' && args.length) {
      return walk.dispatch(site, args[0], frame, (item, path) => {
        const entity = entityOf(walk, item)
        return entity ? [settle(path, { ...base, qb: { ...qb, mode, main: entity } })] : next({ mode })
      })
    }
    return next({ mode })
  }
  if (method === 'into') {
    return walk.dispatch(site, args[0] ?? external, frame, (item, path) => {
      const entity = entityOf(walk, item)
      return entity ? [settle(path, { ...base, qb: { ...qb, main: entity } })] : unknown(walk, 'typeorm.entity', "Pabalu couldn't resolve the TypeORM entity", site, path)
    })
  }
  if (method === 'orUpdate') return next({ upsert: true })
  if (joins.has(method)) return joinOf(walk, base, args, site, frame)
  if (chain.has(method)) return next({})
  if (quiet.has(method)) return [settle(frame, method === 'clone' ? base : data)]
  return unknown(walk, 'typeorm.call', 'Unresolved TypeORM query builder method may read or write data', site, frame)
}

/** `leftJoin('u.posts', 'p')` follows the relation from an alias; `leftJoin(Post, 'p', 'condition')` names the entity. */
function joinOf(walk: Walker, base: Orm, args: Value[], site: Node, frame: Frame): Frame[] {
  const qb = base.qb!
  const text = aliasOf(args[0])
  const alias = aliasOf(args[1])
  let entity: string | undefined
  if (text?.includes('.')) {
    const [from, field] = text.split('.')
    const origin = qb.aliases[from]
    entity = origin ? walk.context.typeorm?.links.find(link => link.from === origin && link.field === field)?.to : undefined
  } else entity = entityOf(walk, args[0])
  if (!entity) return unknown(walk, 'typeorm.entity', "Pabalu couldn't resolve the TypeORM join", site, frame)
  return [settle(frame, { ...base, qb: { ...qb, aliases: { ...qb.aliases, ...(alias && { [alias]: entity }) }, joined: [...qb.joined, entity] } })]
}
