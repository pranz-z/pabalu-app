import type { Node } from 'ts-morph'
import type { Model } from '../../shared/index.js'
import type { ReferentialAction } from '../schema/index.js'
import { callFrame, describe, queryDetail, withDisplayFrame } from './teaching.js'
import type { Walker } from './walker.js'
import { alternatives, clone, data, empty, external, promise, shape, type Frame, type Value } from './values.js'

const reads = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy'])
const writes = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn', 'upsert', 'delete', 'deleteMany'])
const relations = new Set(['include', 'select', 'where', 'orderBy'])
const logical = new Set(['AND', 'OR', 'NOT', 'some', 'every', 'none', 'is', 'isNot'])

export function isModelQuery(walk: Walker, target: Value): boolean {
  return target.kind === 'operation' && !target.client && walk.byAccessor.has(target.model ?? '') &&
    (reads.has(target.name) || writes.has(target.name))
}

export function transactionDisplay(walk: Walker, site: Node, name: string, frame: Frame, size?: number) {
  const display = callFrame(site, site, name, frame, 'transaction')
  walk.flow.step(site, 'transaction', name, frame, { transactionKey: display.key, transactionSize: size })
  return display
}

export function prismaCall(walk: Walker, op: Extract<Value,{ kind:'operation' }>, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  walk.covered.add(site)
  if (op.client) {
    if (op.name === '$extends') {
      const config = args[0] && shape(args[0], frame)
      if (!config || config.has('query') || config.has('client') || config.has('model')) walk.reportData(site, 'prisma.query', 'Prisma extension may reach custom client or query effects', frame)
      return [{ ...frame, value: { kind: 'client' } }]
    }
    if (op.name === '$transaction') {
      const callback = args[0]
      const display = transactionDisplay(walk, site, '$transaction', frame, callback?.kind === 'array' && !callback.open ? callback.entries.length : undefined)
      if (callback && alternatives(callback).every(item => item.kind === 'fn')) {
        return withDisplayFrame(frame, display, displayFrames => walk.invoke(callback, [{kind: 'client'}], site, { ...frame, displayFrames }, observe)
          .map(result => ({ ...result, displayFrames: frame.displayFrames })))
      }
      if (callback?.kind === 'array' && !callback.open) return [{ ...frame, value: promise(frame,external) }]
      walk.reportData(site, 'prisma.query', 'Unresolved Prisma transaction body or batch', frame)
      return [{ ...frame, value: external }]
    }
    walk.reportData(site, 'prisma.query', 'Unknown Prisma client operation ' + op.name, frame)
    return [{ ...frame, value: external }]
  }
  const model = walk.byAccessor.get(op.model ?? '')
  if (!model || (!reads.has(op.name) && !writes.has(op.name))) {
    walk.reportData(site, 'prisma.query', 'Cannot resolve Prisma model operation ' + (op.model ?? '[dynamic]') + '.' + op.name, frame)
    return [{ ...frame, value: external }]
  }
  walk.queryCalls.add(site)
  const failure = frame.capture ? clone(frame) : undefined
  const query = describe(() => queryDetail(op.name, args, frame))
  const queryId = reads.has(op.name) ? walk.flow.read(site, model.name, op.name, frame, { query })
    : walk.flow.write(site, model.name, op.name, frame, query)
  if (op.name === 'delete' || op.name === 'deleteMany') {
    for (const [table, effect] of cascades(walk.context.prismaActions ?? [], model.name)) walk.flow.write(site, table, effect, frame, undefined, { via: 'cascade' })
  }
  for (const argument of args[0] ? alternatives(args[0]) : []) {
    const options = shape(argument, frame)
    if (!options) walk.reportData(site, 'prisma.query', 'Cannot determine Prisma query options', frame)
    else {
      for (const [key,value] of options) {
        if (relations.has(key)) relationReads(walk, model, value, key, site, frame, queryId)
        if (writes.has(op.name) && (key === 'data' || (op.name === 'upsert' && (key === 'create' || key === 'update')))) {
          writeData(walk, model, value, site, frame)
        }
      }
    }
  }
  const result: Frame[] = [{ ...frame, value: promise(frame,data) }]
  if (failure) result.push({ ...failure, predecessors: frame.predecessors, value: promise(failure,external,true) })
  return result
}

// Rows the database deletes or clears after a delete of `model`: Cascade deletes and goes on, SetNull and SetDefault update.
function cascades(actions: readonly ReferentialAction[], model: string) {
  const found: [string, 'delete' | 'update'][] = []
  const deleted = new Set([model]), updated = new Set<string>()
  const queue = [model]
  while (queue.length) {
    const current = queue.shift()!
    for (const action of actions) {
      if (action.to !== current) continue
      if (action.onDelete === 'Cascade' && !deleted.has(action.from)) {
        deleted.add(action.from)
        found.push([action.from, 'delete'])
        queue.push(action.from)
      } else if ((action.onDelete === 'SetNull' || action.onDelete === 'SetDefault') && !updated.has(action.from)) {
        updated.add(action.from)
        found.push([action.from, 'update'])
      }
    }
  }
  return found
}

function isAbsent(value: Value) {
  return value.kind === 'primitive' && (value.value === false || value.value === null || value.value === undefined)
}

function relationReads(walk: Walker, model: Model, value: Value, mode: string, site: Node, frame: Frame, queryId: string, depth = 0) {
  if (value.kind === 'alternatives') {
    for (const item of value.items) relationReads(walk, model, item, mode, site, frame, queryId, depth)
    return
  }
  if (isAbsent(value) || (value.kind === 'primitive' && value.value === true)) return
  if (depth >= 30) {
    walk.reportData(site, 'prisma.query', 'Prisma relation options exceed the analysis limit', frame)
    return
  }
  if (value.kind === 'array') {
    for (const entry of value.entries) relationReads(walk, model, entry, mode, site, frame, queryId, depth + 1)
    if (!value.open) return
  }
  const fields = shape(value, frame)
  if (!fields) {
    walk.reportData(site, 'prisma.query', 'Cannot determine ' + mode + ' relation fields', frame)
    return
  }
  for (const [key, child] of fields) {
    if (relations.has(key) || logical.has(key) || (key === '_count' && mode !== 'orderBy')) {
      relationReads(walk, model, child, relations.has(key) ? key : mode, site, frame, queryId, depth + 1)
      continue
    }
    const destination = model.fields.find(field => field.name === key)
    const target = destination && walk.models.get(destination.type)
    if (!target) continue
    for (const option of alternatives(child)) {
      if (isAbsent(option) && !(mode === 'where' && option.kind === 'primitive' && option.value === null)) continue
      if (option.kind === 'unknown' || option.kind === 'external') {
        walk.reportData(site, 'prisma.query', 'Cannot determine whether relation ' + key + ' is queried',frame)
        continue
      }
      if (target.kind !== 'type') walk.flow.read(site,target.name,mode,frame,{ relatedTo: queryId })
      if (mode !== 'orderBy' || option.kind !== 'primitive') relationReads(walk,target,option,mode,site,frame,queryId,depth + 1)
    }
  }
}

function writeData(walk: Walker, model: Model, value: Value, site: Node, frame: Frame) {
  if (value.kind === 'alternatives') {
    for (const item of value.items) writeData(walk, model, item, site, frame)
    return
  }
  if (value === empty || isAbsent(value)) return
  if (value.kind === 'array' && !value.open) {
    for (const entry of value.entries) writeData(walk, model, entry, site, frame)
    return
  }
  const fields = shape(value, frame)
  if (!fields) {
    walk.reportData(site, 'prisma.query', 'Cannot determine property names in Prisma write data', frame)
    return
  }
  for (const field of model.fields) {
    if (!fields.has(field.name) || !walk.models.has(field.type)) continue
    const data = fields.get(field.name)!
    if (alternatives(data).some(item => !isAbsent(item))) walk.reportData(site, 'prisma.query', 'Possible nested write through ' + model.name + '.' + field.name, frame)
  }
}
