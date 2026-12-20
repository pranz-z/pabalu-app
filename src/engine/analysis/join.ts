import { sameRef } from './supabase.js'
import { sameQuery } from '../querybuilder/client.js'
import { alternatives, data, dataOnly, empty, external, unbound, unknown, type Frame, type Value } from './values.js'

export function sameValue(left: Value, right: Value): boolean {
  if (left === right) return true
  switch (left.kind) {
    case 'alternatives': return right.kind === left.kind && left.items.length === right.items.length &&
      left.items.every(item => right.items.some(candidate => sameValue(item,candidate)))
    case 'primitive': return right.kind === left.kind && Object.is(left.value, right.value) && left.sqlOrigin === right.sqlOrigin
    case 'data': return right.kind === left.kind && left.family === right.family
    case 'typed': return right.kind === left.kind && left.node === right.node && left.type === right.type
    case 'external': return right.kind === left.kind && left.module === right.module && left.name === right.name &&
      left.risk === right.risk && left.auth === right.auth
    case 'builtin':
    case 'cache': return right.kind === left.kind && left.name === right.name
    case 'client': return right.kind === left.kind
    case 'postgres': return right.kind === left.kind && left.mode === right.mode
    case 'typeorm': return right.kind === 'typeorm' && JSON.stringify(left) === JSON.stringify(right)
    case 'sequelize': return right.kind === 'sequelize' && left.role === right.role && left.model === right.model && left.origin === right.origin
    case 'qb': return sameQuery(left, right)
    case 'sql': return right.kind === left.kind && left.dialect === right.dialect && left.style === right.style && left.role === right.role && left.effects === right.effects
    case 'supabase': return right.kind === left.kind && sameRef(left.ref, right.ref)
    case 'delegate': return right.kind === left.kind && left.model === right.model
    case 'operation': return right.kind === left.kind && left.model === right.model && left.name === right.name && left.client === right.client
    case 'class':
    case 'namespace': return right.kind === left.kind && left.node === right.node
    case 'fn': return right.kind === left.kind && left.node === right.node && left.receiver === right.receiver &&
      sameClosure(left.closure,right.closure) && sameArguments(left.bound,right.bound)
    case 'promise': return right.kind === left.kind && left.rejected === right.rejected && left.terminator === right.terminator &&
      left.writes.size === right.writes.size && [...left.writes].every(write => right.writes.has(write)) &&
      sameValue(left.value, right.value)
    case 'method': return right.kind === left.kind && left.name === right.name && sameValue(left.receiver, right.receiver)
    default: return left.kind.startsWith('mongo-') && right.kind === left.kind && sameMongo(left, right)
  }
}

/** MongoDB values are plain records: equal when every field is. */
function sameMongo(left: Value, right: Value): boolean {
  const a = left as unknown as Record<string, unknown>, b = right as unknown as Record<string, unknown>
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].every(key => Array.isArray(a[key]) && Array.isArray(b[key])
    ? (a[key] as unknown[]).join('|') === (b[key] as unknown[]).join('|')
    : key === 'doc' && a[key] && b[key] ? sameValue(a[key] as Value, b[key] as Value) : a[key] === b[key])
}

function sameClosure(left: Map<import('ts-morph').Node, Value> | undefined, right: typeof left): boolean {
  if (left === right) return true
  return !!left && !!right && left.size === right.size && [...left].every(([key,value]) => {
    const other = right.get(key)
    return other !== undefined && sameValue(value,other)
  })
}

function sameArguments(left: Value[] | undefined, right: typeof left): boolean {
  return left === right || (!!left && !!right && left.length === right.length &&
    left.every((value,index) => sameValue(value,right[index])))
}

function plain(value: Value): boolean {
  return value.kind === 'primitive' || value.kind === 'data' || value.kind === 'typed' || value.kind === 'unknown' ||
    (value.kind === 'external' && !value.module && !value.name && !value.risk && !value.auth) ||
    (value.kind === 'method' && plain(value.receiver))
}

export function joinValues(values: Value[], overflow: () => void = () => {}, frame?: Frame): Value {
  if (values.length && values.every(value => value === values[0])) return values[0]
  const items: Value[] = []
  const promises = new Map<string, Extract<Value,{ kind:'promise' }>>()
  for (const item of values.flatMap(alternatives)) {
    if (item.kind === 'promise') {
      // Outcome-specific write facts survive storing a promise and awaiting it later.
      const key = item.terminator ?? (item.rejected ? 'rejected' : 'fulfilled')
      const previous = promises.get(key)
      promises.set(key, previous ? {
        ...item,
        writes:new Set([...previous.writes].filter(write => item.writes.has(write))),
        value:joinValues([previous.value,item.value],overflow,frame),
      } : item)
    } else if (!items.some(previous => sameValue(previous,item))) {
      items.push(item)
    }
  }
  items.push(...promises.values())
  const scalars = items.filter(plain)
  if (scalars.length > 4) {
    const widened = scalars.some(item => item.kind === 'unknown') ? unknown :
      scalars.every(item => item.kind === 'primitive' || item.kind === 'data') ? data : external
    return joinValues([...items.filter(item => !plain(item)), widened], overflow, frame)
  }
  // Preserve the identities of data containers so later writes remain visible through aliases.
  if (items.length > 16 && (!frame || items.some(item => !dataOnly(item,frame)))) {
    overflow()
    return unknown
  }
  if (items.length < 2) return items[0] ?? empty
  return { kind:'alternatives', items }
}

function mergeMap<K>(left: Map<K, Value>, right: Map<K, Value>, missing: (key: K) => Value, overflow: () => void, frame: Frame) {
  const result = new Map<K, Value>()
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    result.set(key, joinValues([left.get(key) ?? missing(key), right.get(key) ?? missing(key)], overflow, frame))
  }
  return result
}

export function mergeFrames(paths: Frame[], overflow: (path: Frame) => void): Frame[] {
  const groups = new Map<string, Frame>()
  for (const path of paths) {
    const key = path.kind + ':' + (path.label ?? '')
    const previous = groups.get(key)
    if (!previous) {
      groups.set(key, path)
      continue
    }
    const report = () => overflow(path)
    const combined: Frame = {
      ...previous,
      writes:new Set([...previous.writes].filter(write => path.writes.has(write))),
      mayWrites:new Set([...previous.mayWrites, ...path.mayWrites]),
      // A query counts as run after the join only when it ran on both paths.
      ran:previous.ran && path.ran ? new Set([...previous.ran].filter(item => path.ran!.has(item))) : undefined,
      objects:new Map(previous.objects),
      predecessors:new Map(),
      edge:undefined,
    }
    for (const predecessor of [previous, path]) {
      for (const incoming of predecessor.predecessors.values()) {
        const label = predecessor.edge ?? incoming.label
        combined.predecessors.set(incoming.from + ':' + (label ?? ''), { from:incoming.from, label })
      }
    }
    for (const object of new Set([...previous.objects.keys(), ...path.objects.keys()])) {
      const base = object.kind === 'object' ? object.props : undefined
      const left = previous.objects.get(object) ?? base ?? new Map<string, Value>()
      const right = path.objects.get(object) ?? base ?? new Map<string, Value>()
      combined.objects.set(object, left === right ? left : mergeMap(left, right, key =>
        object.kind === 'array' && /^\d+$/.test(key) ? object.entries[Number(key)] ?? empty : empty, report, combined))
    }
    combined.value = joinValues([previous.value, path.value], report, combined)
    combined.env = mergeMap(previous.env, path.env, () => unbound, report, combined)
    combined.globals = mergeMap(previous.globals, path.globals, name => ({kind:'cache',name}), report, combined)
    groups.set(key, combined)
  }
  return [...groups.values()]
}
