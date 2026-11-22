import type { Node } from 'ts-morph'
import type { Model } from '../../shared/index.js'
import type { Walker } from './walker.js'
import { clone, empty, external, shape, type Frame, type Value } from './values.js'

const reads = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy'])
const writes = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn', 'upsert', 'delete', 'deleteMany'])
const relations = new Set(['include', 'select', 'where', 'orderBy'])
const logical = new Set(['AND', 'OR', 'NOT', 'some', 'every', 'none', 'is', 'isNot'])

export function prismaCall(walk: Walker, op: Extract<Value,{ kind:'operation' }>, args: Value[], site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  if (op.client) {
    if (op.name === '$extends') {
      const config = args[0] && shape(args[0], frame)
      if (!config || config.has('query') || config.has('client') || config.has('model')) walk.report(site, 'Prisma extension may reach custom client or query effects', frame)
      return [{ ...frame, value: { kind: 'client' } }]
    }
    if (op.name === '$transaction') {
      walk.flow.step(site, 'transaction', '$transaction', frame)
      const callback = args[0]
      if (callback?.kind === 'fn') return walk.invoke(callback, [{kind: 'client'}], site, frame, true)
      if (callback?.kind === 'array' && !callback.open) return [{ ...frame, value: { kind: 'promise', value: external } }]
      walk.report(site, 'Unresolved Prisma transaction body or batch', frame)
      return [{ ...frame, value: external }]
    }
    walk.report(site, 'Unknown Prisma client operation ' + op.name, frame)
    return [{ ...frame, value: external }]
  }
  const model = walk.byAccessor.get(op.model ?? '')
  if (!model || (!reads.has(op.name) && !writes.has(op.name))) {
    walk.report(site, 'Cannot resolve Prisma model operation ' + (op.model ?? '[dynamic]') + '.' + op.name, frame)
    return [{ ...frame, value: external }]
  }
  const failure = frame.capture ? clone(frame) : undefined
  if (reads.has(op.name)) walk.flow.read(site, model.name, op.name, frame)
  else walk.flow.write(site, model.name, op.name, frame)
  if (args[0]) {
    const options = shape(args[0], frame)
    if (!options) walk.report(site, 'Cannot determine Prisma query options', frame)
    else {
      for (const [key,value] of options) {
        if (relations.has(key)) relationReads(walk, model, value, key, site, frame)
        if (writes.has(op.name) && (key === 'data' || (op.name === 'upsert' && (key === 'create' || key === 'update')))) {
          writeData(walk, model, value, site, frame)
        }
      }
    }
  }
  const result: Frame[] = [{ ...frame, value: { kind: 'promise', value: external } }]
  if (failure) result.push({ ...failure, from: frame.from, value: { kind: 'promise', value: external, rejected: true } })
  return result
}

function isAbsent(value: Value) {
  return value.kind === 'primitive' && (value.value === false || value.value === null || value.value === undefined)
}

function relationReads(walk: Walker, model: Model, value: Value, mode: string, site: Node, frame: Frame, depth = 0) {
  if (isAbsent(value) || (value.kind === 'primitive' && value.value === true)) return
  if (depth >= 30) {
    walk.report(site, 'Prisma relation options exceed the analysis limit', frame)
    return
  }
  if (value.kind === 'array') {
    for (const entry of value.entries) relationReads(walk, model, entry, mode, site, frame, depth + 1)
    if (!value.open) return
  }
  const fields = shape(value, frame)
  if (!fields) {
    walk.report(site, 'Cannot determine ' + mode + ' relation fields', frame)
    return
  }
  for (const [key, child] of fields) {
    if (relations.has(key) || logical.has(key) || (key === '_count' && mode !== 'orderBy')) {
      relationReads(walk, model, child, relations.has(key) ? key : mode, site, frame, depth + 1)
      continue
    }
    const destination = model.fields.find(field => field.name === key)
    const target = destination && walk.models.get(destination.type)
    if (!target || (isAbsent(child) && !(mode === 'where' && child.kind === 'primitive' && child.value === null))) continue
    if (child.kind === 'unknown' || child.kind === 'external') {
      walk.report(site, 'Cannot determine whether relation ' + key + ' is queried', frame)
      continue
    }
    if (target.kind !== 'type') walk.flow.read(site, target.name, mode, frame)
    if (mode !== 'orderBy' || child.kind !== 'primitive') relationReads(walk, target, child, mode, site, frame, depth + 1)
  }
}

function writeData(walk: Walker, model: Model, value: Value, site: Node, frame: Frame) {
  if (value === empty || isAbsent(value)) return
  if (value.kind === 'array' && !value.open) {
    for (const entry of value.entries) writeData(walk, model, entry, site, frame)
    return
  }
  const fields = shape(value, frame)
  if (!fields) {
    walk.report(site, 'Cannot determine property names in Prisma write data', frame)
    return
  }
  for (const field of model.fields) {
    if (!fields.has(field.name) || !walk.models.has(field.type)) continue
    const data = fields.get(field.name)!
    if (!isAbsent(data)) walk.report(site, 'Possible nested write through ' + model.name + '.' + field.name, frame)
  }
}
