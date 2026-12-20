import { Node } from 'ts-morph'
import type { CauseCode } from '../../shared/causes.js'
import { joinValues } from '../analysis/join.js'
import { functionValue } from '../analysis/bindings.js'
import { alternatives, capabilities, clone, data, external, primitive, promise, properties, settle, type Frame, type Value } from '../analysis/values.js'
import type { Walker } from '../analysis/walker.js'
import { pluralize } from './names.js'
import { type SequelizeCatalog, type SequelizeLink } from './models.js'

export type Orm = Extract<Value, { kind: 'sequelize' }>
type Op = 'create' | 'update' | 'delete' | 'upsert'

const reads = new Set(['findAll', 'findOne', 'findByPk', 'findAndCountAll', 'count', 'max', 'min', 'sum', 'aggregate'])
const writes: Record<string, Op> = { create: 'create', bulkCreate: 'create', update: 'update', increment: 'update', decrement: 'update', restore: 'update', destroy: 'delete', truncate: 'delete', upsert: 'upsert' }
/** Model methods that only set the model up or describe it. */
const setup = new Set(['init', 'belongsTo', 'hasMany', 'hasOne', 'belongsToMany', 'addHook', 'removeHook', 'hasHook', 'hasHooks', 'hook', 'addScope', 'removeAttribute', 'getTableName', 'getAttributes', 'describe', 'primaryKeyAttribute', 'getAssociations'])
const instanceData = new Set(['get', 'set', 'getDataValue', 'setDataValue', 'toJSON', 'changed', 'previous', 'equals', 'equalsOneOf', 'validate', 'where', 'isSoftDeleted'])
const instanceWrites: Record<string, Op> = { update: 'update', increment: 'update', decrement: 'update', restore: 'update', destroy: 'delete' }
const helpers = new Set(['fn', 'col', 'where', 'and', 'or', 'cast', 'json', 'Op', 'DataTypes', 'Sequelize', 'Model'])
const rawReason = "Pabalu doesn't follow Sequelize raw SQL"

const catalogOf = (walk: Walker) => walk.context.sequelize
const asPromise = (frame: Frame, value: Value) => settle(frame, promise(frame, value))
const instance = (model: string, origin: 'new' | 'read'): Orm => ({ kind: 'sequelize', role: 'instance', model, origin })
const modelValue = (model: string): Orm => ({ kind: 'sequelize', role: 'model', model })

function unknown(walk: Walker, cause: CauseCode, reason: string, site: Node, frame: Frame): Frame[] {
  walk.reportData(site, cause, reason, frame)
  return [asPromise(frame, external)]
}

/** `new Sequelize(...)`, and helpers imported from `sequelize` (`fn`, `col`, `literal`, ...). */
export function sequelizeConstruct(walk: Walker, target: Value, args: Value[], site: Node, frame: Frame, construct: boolean): Frame[] | undefined {
  const named = target.kind === 'external' ? target : target.kind === 'method' && target.receiver.kind === 'external' ? { ...target.receiver, name: target.name } : undefined
  if (!named || (named.module !== 'sequelize' && named.module !== 'sequelize-typescript' && named.module !== '@sequelize/core')) return
  const name = named.name
  if (construct && (name === 'Sequelize' || (named.module === 'sequelize' && (name === 'default' || name === '*')))) {
    walk.covered.add(site)
    if (args.some(arg => capabilities(arg, frame))) walk.reportData(site, 'client.escapes', 'Sequelize options may use another data capability', frame)
    return [settle(frame, { kind: 'sequelize', role: 'db' })]
  }
  if (!construct && name === 'literal') {
    walk.covered.add(site)
    walk.rawSqlCovered.add(site)
    walk.reportData(site, 'sequelize.raw-sql', rawReason, frame)
    return [settle(frame, data)]
  }
  if (!construct && name && helpers.has(name)) {
    walk.covered.add(site)
    return [settle(frame, data)]
  }
}

/** A property read on a Sequelize value. */
export function sequelizeMember(walk: Walker, base: Orm, key: string | undefined, site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  const catalog = catalogOf(walk)
  const parent = site.getParent()
  const called = !!parent && Node.isCallExpression(parent) && parent.getExpression() === site
  if (base.role === 'db' && key === 'models') return [settle(frame, { kind: 'sequelize', role: 'models' })]
  if (base.role === 'models') {
    const known = key !== undefined && catalog && modelNames(catalog).includes(key)
    if (!known) { walk.reportData(site, 'sequelize.model', "Pabalu couldn't resolve the Sequelize model", frame); return [settle(frame, external)] }
    return [settle(frame, modelValue(key!))]
  }
  if ((base.role === 'model' || base.role === 'instance') && key === 'sequelize') return [settle(frame, { kind: 'sequelize', role: 'db' })]
  if (base.role === 'model' && !called) return [settle(frame, data)]
  if (base.role === 'instance' && !called && key !== undefined) {
    const link = catalog && base.model ? accessorLink(catalog, base.model, key, '') : undefined
    if (link) return [settle(frame, link.many ? { kind: 'array', entries: [instance(link.link.to, 'read')], open: true } : joinValues([instance(link.link.to, 'read'), primitive(null)], undefined, frame))]
    return [settle(frame, data)]
  }
  if (base.role === 'instance' && called && key !== undefined && catalog && base.model) {
    // A method the model class declares runs with the instance as `this`.
    const declared = classOf(catalog, base.model)?.getInstanceMethod(key)
    if (declared?.getBody()) return [settle(frame, { ...functionValue(declared, frame), receiver: base })]
  }
  return [settle(frame, { kind: 'method', receiver: base, name: key ?? '[dynamic]' })]
}

function modelNames(catalog: SequelizeCatalog) {
  return catalog.models.map(model => model.name)
}

function classOf(catalog: SequelizeCatalog, model: string) {
  for (const [node, name] of catalog.classes) if (name === model && Node.isClassDeclaration(node)) return node
}

/** A Sequelize model class read where the class doesn't declare the member itself. */
export function modelClass(walk: Walker, node: Node): Orm | undefined {
  const name = catalogOf(walk)?.classes.get(node)
  return name ? modelValue(name) : undefined
}

/** The alias an association is known by: `as`, else Sequelize's default (the target's name, plural for the many sides). */
function aliasOf(link: SequelizeLink): string[] {
  if (link.as !== undefined) return [link.as]
  const many = link.kind === 'hasMany' || link.kind === 'belongsToMany'
  const plural = pluralize(link.to)
  return many ? (plural ? [plural] : []) : [link.to]
}

const upper = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)

/** The association an accessor name (`getBooks`, `addBook`) or an alias (`books`) refers to. */
function accessorLink(catalog: SequelizeCatalog, model: string, name: string, prefix: string): { link: SequelizeLink; many: boolean } | undefined {
  const suffix = name.slice(prefix.length)
  if (!suffix) return
  const found = catalog.links.filter(link => link.from === model && aliasOf(link).some(alias => {
    if (!prefix) return alias === suffix
    return upper(alias) === suffix || upper(pluralize(suffix) ?? '') === upper(alias)
  }))
  if (found.length !== 1) return
  const link = found[0]
  return { link, many: link.kind === 'hasMany' || link.kind === 'belongsToMany' }
}

/** A model value: a Sequelize model, or a model class. */
function modelName(catalog: SequelizeCatalog, value: Value): string | undefined {
  if (value.kind === 'sequelize' && value.role === 'model') return value.model
  if (value.kind === 'class') return catalog.classes.get(value.node)
}

/** Models an `include` reaches from `model`. Problems are the parts Pabalu couldn't read. */
function included(catalog: SequelizeCatalog, model: string, value: Value | undefined, frame: Frame, models: Set<string>, problems: string[], depth = 0) {
  if (!value || depth > 6) return
  const items = alternatives(value)
  if (items.length !== 1) { problems.push("Pabalu couldn't resolve the Sequelize include"); return }
  const item = items[0]
  const through = (link: SequelizeLink) => {
    models.add(link.to)
    if (link.through) models.add(link.through)
    if (link.throughTable) problems.push('Sequelize through table ' + link.throughTable + ' has no model')
  }
  const byModel = (target: string, as?: string) => {
    const links = catalog.links.filter(link => link.from === model && link.to === target && (as === undefined || aliasOf(link).includes(as)))
    if (!links.length) { problems.push(target + " isn't associated to " + model + (as ? ' as ' + as : '')); return }
    links.forEach(through)
    return target
  }
  const byAlias = (alias: string) => {
    const links = catalog.links.filter(link => link.from === model && aliasOf(link).includes(alias))
    if (links.length !== 1) { problems.push('Sequelize association ' + alias + " isn't on " + model); return }
    through(links[0])
    return links[0].to
  }
  if (item.kind === 'array') {
    if (item.open) { problems.push("Pabalu couldn't resolve the Sequelize include"); return }
    for (const entry of item.entries) included(catalog, model, entry, frame, models, problems, depth)
    return
  }
  const direct = modelName(catalog, item)
  if (direct) { byModel(direct); return }
  if (item.kind === 'primitive' && typeof item.value === 'string') { byAlias(item.value); return }
  if (item.kind === 'object') {
    const props = properties(item, frame)
    const text = (key: string) => { const found = props.get(key); return found?.kind === 'primitive' && typeof found.value === 'string' ? found.value : undefined }
    if (item.open) { problems.push("Pabalu couldn't resolve the Sequelize include"); return }
    let target: string | undefined
    const all = props.get('all')
    if (all) {
      if (!(all.kind === 'primitive' && all.value === true) || props.has('nested')) { problems.push("Pabalu couldn't resolve the Sequelize include"); return }
      for (const link of catalog.links.filter(link => link.from === model)) through(link)
      return
    }
    const given = props.get('model')
    const association = props.get('association')
    if (given) {
      const [one, ...more] = alternatives(given)
      const name = more.length ? undefined : modelName(catalog, one)
      if (!name) { problems.push("Pabalu couldn't resolve the Sequelize include"); return }
      if (props.has('as') && text('as') === undefined) { problems.push("Pabalu couldn't resolve the Sequelize include alias"); return }
      target = byModel(name, text('as'))
    } else if (association) {
      const alias = association.kind === 'primitive' && typeof association.value === 'string' ? association.value : undefined
      if (alias === undefined) { problems.push("Pabalu couldn't resolve the Sequelize include"); return }
      target = byAlias(alias)
    } else { problems.push("Pabalu couldn't resolve the Sequelize include"); return }
    if (target && props.has('include')) included(catalog, target, props.get('include'), frame, models, problems, depth + 1)
    return
  }
  problems.push("Pabalu couldn't resolve the Sequelize include")
}

/** What a read brings in: the model itself and its includes. */
function readModels(walk: Walker, model: string, options: Value | undefined, site: Node, frame: Frame): string[] {
  const catalog = catalogOf(walk)!
  const models = new Set([model])
  const problems: string[] = []
  for (const item of options ? alternatives(options) : []) {
    if (item.kind !== 'object') continue
    if (item.open) problems.push("Pabalu couldn't resolve the Sequelize options")
    const include = properties(item, frame).get('include')
    if (include) included(catalog, model, include, frame, models, problems)
  }
  if (catalog.scoped.has(model)) problems.push('The default scope of Sequelize model ' + model + ' may include more models')
  for (const problem of new Set(problems)) walk.reportData(site, 'sequelize.call', problem, frame)
  return [...models]
}

const optionKey = (options: Value | undefined, key: string, frame: Frame) =>
  !!options && alternatives(options).some(item => item.kind === 'object' && properties(item, frame).has(key))

/** Deletes reach every model whose association to this one says `onDelete: 'CASCADE'`, and on from there. */
function cascades(catalog: SequelizeCatalog, model: string): string[] {
  const found: string[] = []
  const queue = [model]
  const seen = new Set(queue)
  while (queue.length) {
    const current = queue.shift()!
    for (const link of catalog.links) {
      if (link.onDelete?.toUpperCase() !== 'CASCADE') continue
      // The rows that hold the key go: the target of `hasMany`/`hasOne`, the source of `belongsTo`.
      const holder = link.kind === 'belongsTo' ? (link.to === current ? link.from : undefined) : link.kind !== 'belongsToMany' && link.from === current ? link.to : undefined
      if (holder && !seen.has(holder)) { seen.add(holder); found.push(holder); queue.push(holder) }
    }
  }
  return found
}

interface Effects { read?: string[]; write?: { model: string; op: Op }[]; cascade?: string[] }

function record(walk: Walker, effects: Effects, result: Value, site: Node, frame: Frame): Frame[] {
  const catalog = catalogOf(walk)!
  // A query's result is data: the sweep doesn't look into its arguments again.
  walk.queryCalls.add(site)
  walk.otherInvocations.delete(site)
  for (const model of effects.read ?? []) walk.flow.read(site, model, 'select', frame)
  for (const { model, op } of effects.write ?? []) {
    if (catalog.allHooks || catalog.hooks.has(model)) walk.reportData(site, 'sequelize.hooks', 'Sequelize model ' + model + ' has hooks, which may run more effects', frame)
    walk.flow.write(site, model, op, frame)
  }
  for (const model of effects.cascade ?? []) walk.flow.write(site, model, 'delete', frame, undefined, { via: 'cascade' })
  const failure = frame.capture && clone(frame, { kind: 'throw', value: external, edge: 'query failed' })
  const paths = failure ? [settle(frame, external), failure] : [settle(frame, external)]
  return paths.map(path => settle({ ...path, kind: 'next' }, promise(path, path.kind === 'throw' ? external : result, path.kind === 'throw')))
}

/** A method on a Sequelize instance, model, transaction or the models map. */
export function sequelizeCall(walk: Walker, base: Orm, method: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  walk.covered.add(site)
  walk.usedSequelize = true
  const catalog = catalogOf(walk)
  if (!catalog || !catalog.models.length) return unknown(walk, 'sequelize.no-models', 'No Sequelize models were found, so Pabalu cannot check table effects', site, frame)
  if (base.role === 'transaction') {
    if (method === 'commit' || method === 'rollback') return [asPromise(frame, external)]
    if (method === 'afterCommit') return unknown(walk, 'sequelize.call', "Pabalu doesn't follow Sequelize afterCommit callbacks", site, frame)
    return unknown(walk, 'sequelize.call', 'Unresolved Sequelize transaction method may read or write data', site, frame)
  }
  if (base.role === 'db') return dbCall(walk, catalog, method, args, site, frame, observe)
  if (base.role === 'models') return unknown(walk, 'sequelize.model', "Pabalu couldn't resolve the Sequelize model", site, frame)
  if (!base.model) return unknown(walk, 'sequelize.model', "Pabalu couldn't resolve the Sequelize model", site, frame)
  if (base.role === 'instance') return instanceCall(walk, catalog, base, method, args, site, frame)
  return modelCall(walk, catalog, base.model, method, args, site, frame)
}

function dbCall(walk: Walker, catalog: SequelizeCatalog, method: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  if (method === 'define') {
    const model = catalog.defines.get(site)
    return model ? [settle(frame, modelValue(model))] : unknown(walk, 'sequelize.model', "Pabalu couldn't resolve the Sequelize model", site, frame)
  }
  if (method === 'model' || method === 'isDefined') {
    const [name] = args
    const known = name?.kind === 'primitive' && typeof name.value === 'string' && modelNames(catalog).includes(name.value) ? name.value : undefined
    if (method === 'isDefined') return [settle(frame, data)]
    return known ? [settle(frame, modelValue(known))] : unknown(walk, 'sequelize.model', "Pabalu couldn't resolve the Sequelize model", site, frame)
  }
  if (method === 'query') { walk.rawSqlCovered.add(site); return unknown(walk, 'sequelize.raw-sql', rawReason, site, frame) }
  if (method === 'literal') { walk.rawSqlCovered.add(site); walk.reportData(site, 'sequelize.raw-sql', rawReason, frame); return [settle(frame, data)] }
  if (method === 'transaction') {
    const body = args.find(arg => alternatives(arg).every(item => item.kind === 'fn'))
    const transaction: Orm = { kind: 'sequelize', role: 'transaction' }
    if (!body) return [asPromise(frame, transaction)]
    return walk.invoke(body, [transaction], site, frame, observe).map(path => settle({ ...path, kind: path.kind === 'throw' ? 'throw' : 'next' }, promise(path, path.value, path.kind === 'throw')))
  }
  if (method === 'authenticate' || method === 'close') return [asPromise(frame, external)]
  if (method === 'fn' || method === 'col' || method === 'where' || method === 'and' || method === 'or' || method === 'cast' || method === 'json' || method === 'getDialect' || method === 'getDatabaseName' || method === 'escape') return [settle(frame, data)]
  if (method === 'sync' || method === 'drop') return unknown(walk, 'sequelize.call', "Pabalu doesn't follow Sequelize " + method + ', which changes the database schema', site, frame)
  if (/^(?:addHook|hook|(?:before|after)[A-Z]\w*)$/.test(method)) return [settle(frame, external)]
  return unknown(walk, 'sequelize.call', 'Unresolved Sequelize method may read or write data', site, frame)
}

function modelCall(walk: Walker, catalog: SequelizeCatalog, model: string, method: string, args: Value[], site: Node, frame: Frame): Frame[] {
  const one = instance(model, 'read')
  const many: Value = { kind: 'array', entries: [one], open: true }
  if (reads.has(method)) {
    const options = method === 'findByPk' ? args[1] : args[0]
    const result: Value = method === 'findAll' ? many : method === 'findOne' || method === 'findByPk' ? joinValues([one, primitive(null)], undefined, frame)
      : method === 'findAndCountAll' ? { kind: 'object', props: new Map<string, Value>([['rows', many], ['count', data]]) } : data
    return record(walk, { read: readModels(walk, model, options, site, frame) }, result, site, frame)
  }
  if (method === 'findOrCreate' || method === 'findCreateFind') {
    return record(walk, { read: readModels(walk, model, args[0], site, frame), write: [{ model, op: 'create' }] }, { kind: 'array', entries: [one, data] }, site, frame)
  }
  if (method in writes) {
    const op = method === 'bulkCreate' && optionKey(args[1], 'updateOnDuplicate', frame) ? 'upsert' : writes[method]
    if ((method === 'create' || method === 'bulkCreate') && optionKey(args[1], 'include', frame)) walk.reportData(site, 'sequelize.call', "Pabalu doesn't follow Sequelize nested creates through include", frame)
    const result: Value = method === 'create' ? one : method === 'bulkCreate' ? many : method === 'update' ? { kind: 'array', entries: [data] } : method === 'upsert' ? { kind: 'array', entries: [one, data] } : data
    return record(walk, { write: [{ model, op }], cascade: op === 'delete' ? cascades(catalog, model) : [] }, result, site, frame)
  }
  if (method === 'build') return [settle(frame, instance(model, 'new'))]
  if (method === 'bulkBuild') return [settle(frame, { kind: 'array', entries: [instance(model, 'new')], open: true })]
  if (method === 'unscoped' || method === 'schema') return [settle(frame, modelValue(model))]
  if (method === 'scope') {
    walk.reportData(site, 'sequelize.call', "Pabalu doesn't follow Sequelize scopes, which may add conditions and includes", frame)
    return [settle(frame, modelValue(model))]
  }
  if (setup.has(method) || /^(?:before|after)[A-Z]\w*$/.test(method)) return [settle(frame, external)]
  if (method === 'sync' || method === 'drop') return unknown(walk, 'sequelize.call', "Pabalu doesn't follow Sequelize " + method + ', which changes the database schema', site, frame)
  return unknown(walk, 'sequelize.call', 'Unresolved Sequelize method may read or write data', site, frame)
}

const accessorPrefixes = ['get', 'count', 'has', 'create', 'set', 'add', 'remove'] as const

function instanceCall(walk: Walker, catalog: SequelizeCatalog, base: Orm, method: string, args: Value[], site: Node, frame: Frame): Frame[] {
  const model = base.model!
  if (instanceData.has(method)) return [settle(frame, data)]
  if (method === 'save') return record(walk, { write: [{ model, op: base.origin === 'new' ? 'create' : 'update' }] }, instance(model, 'read'), site, frame)
  if (method === 'reload') return record(walk, { read: [model] }, instance(model, 'read'), site, frame)
  if (method in instanceWrites) {
    const op = instanceWrites[method]
    return record(walk, { write: [{ model, op }], cascade: op === 'delete' ? cascades(catalog, model) : [] }, method === 'destroy' ? data : instance(model, 'read'), site, frame)
  }
  for (const prefix of accessorPrefixes) {
    if (!method.startsWith(prefix) || !/^[A-Z]/.test(method.slice(prefix.length))) continue
    const found = accessorLink(catalog, model, method, prefix)
    if (!found) break
    const { link, many } = found
    const target = link.to
    if (prefix === 'get') {
      const result: Value = many ? { kind: 'array', entries: [instance(target, 'read')], open: true } : joinValues([instance(target, 'read'), primitive(null)], undefined, frame)
      return record(walk, { read: [...readModels(walk, target, args[0], site, frame), ...(link.through ? [link.through] : [])] }, result, site, frame)
    }
    if (prefix === 'count' || prefix === 'has') return record(walk, { read: [target, ...(link.through ? [link.through] : [])] }, data, site, frame)
    if (prefix === 'create') {
      return record(walk, { write: [{ model: target, op: 'create' }, ...(link.through ? [{ model: link.through, op: 'create' as const }] : [])] }, instance(target, 'read'), site, frame)
    }
    // `set`, `add` and `remove` change the side that holds the key.
    if (link.kind === 'belongsToMany') {
      if (!link.through) return unknown(walk, 'sequelize.call', 'Sequelize through table ' + link.throughTable + ' has no model', site, frame)
      const ops: Op[] = prefix === 'set' ? ['create', 'delete'] : prefix === 'add' ? ['create'] : ['delete']
      return record(walk, { write: ops.map(op => ({ model: link.through!, op })) }, data, site, frame)
    }
    return record(walk, { write: [{ model: link.kind === 'belongsTo' ? model : target, op: 'update' }] }, data, site, frame)
  }
  return unknown(walk, 'sequelize.call', 'Unresolved Sequelize method may read or write data', site, frame)
}

