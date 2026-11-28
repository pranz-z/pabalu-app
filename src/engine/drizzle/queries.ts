import { Node } from 'ts-morph'
import type { Walker } from '../analysis/walker.js'
import { alternatives, clone, data, external, promise, properties, settle, unknown, type Frame, type Value } from '../analysis/values.js'
import { describe, queryDetail } from '../analysis/teaching.js'

type Client = Extract<Value,{kind:'drizzle'}>
export interface Builder {
  kind: 'drizzle-query'
  site: Node
  sqlite: boolean
  op: 'select' | 'create' | 'update' | 'delete' | 'upsert'
  table?: string
  reads: string[]
  problems: string[]
  attempt?: boolean
  ready: boolean
  fields?: Value
}

export function embedded(value: Value, frame: Frame, seen = new Set<Value>()): Builder[] {
  if (seen.has(value) || seen.size >= 200) return []
  seen.add(value)
  if (value.kind === 'drizzle-query') return [value]
  if (value.kind === 'drizzle-expression') return value.queries
  const children = value.kind === 'object' ? [...properties(value,frame).values()] : value.kind === 'array' ? value.entries :
    value.kind === 'alternatives' ? value.items : value.kind === 'promise' ? [value.value] : []
  return children.flatMap(child => embedded(child,frame,seen))
}
function combine(builder: Builder, args: Value[], frame: Frame): Builder {
  const sub = args.flatMap(arg => embedded(arg,frame))
  if (!sub.length) return builder
  const reads = [...builder.reads], problems = [...builder.problems]
  for (const q of sub) {
    if (q.op !== 'select' || !q.table || !q.ready) problems.push('Cannot resolve the Drizzle subquery')
    else reads.push(q.table,...q.reads)
    problems.push(...q.problems)
  }
  return {...builder,reads,problems}
}
export function drizzleCall(walk: Walker, client: Client, method: string, args: Value[], site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  const select = ['select','selectDistinct','selectDistinctOn'].includes(method)
  const op = select ? 'select' : method === 'insert' ? 'create' : method === 'update' || method === 'delete' ? method : undefined
  if (!op) {
    walk.report(site,'Unknown Drizzle client method ' + method,frame)
    return [settle(frame,unknown)]
  }
  const table = !select && args[0]?.kind === 'drizzle-table' ? args[0].model : undefined
  return [settle(frame,combine({kind:'drizzle-query',op,site,sqlite:client.sqlite,table,reads:[],problems:[],ready:op === 'delete'},args,frame))]
}
export function executeDrizzle(walk: Walker, q: Builder, frame: Frame, site: Node = q.site): Frame[] {
  const failure = frame.capture && clone(frame,{kind:'throw',value:external,edge:'query failed'})
  if (!q.table) walk.report(site,'Cannot resolve the Drizzle table',frame)
  else if (!q.ready) walk.report(site,'Incomplete Drizzle query',frame)
  else {
    if (q.op === 'select') walk.flow.read(site,q.table,'select',frame)
    else {
      const opts: Value = { kind:'object',props:new Map(q.fields ? [['data',q.fields]] : []) }
      walk.flow.write(site,q.table,q.op,frame,describe(() => queryDetail(q.op,[opts],frame)),q.attempt ? {attempt:true} : {})
    }
    for (const model of new Set(q.reads)) walk.flow.read(site,model,'select',frame)
  }
  for (const reason of new Set(q.problems)) walk.report(site,reason,frame)
  return failure ? [settle(frame,data),failure] : [settle(frame,data)]
}
export function drizzleQueryCall(walk: Walker, q: Builder, name: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  walk.covered.add(site)
  if (['then','catch','finally'].includes(name) || name === 'execute' || (q.sqlite && ['all','run','get','values'].includes(name) && !(name === 'values' && q.op === 'create' && !q.ready))) {
    return executeDrizzle(walk,q,frame,site).flatMap(path => {
      const result = promise(path,path.value,path.kind === 'throw'), next = settle({...path,kind:'next'},result)
      return ['then','catch','finally'].includes(name) ? walk.invoke({kind:'method',receiver:result,name},args,site,next,observe) : [next]
    })
  }
  let next: Builder = {...q,site}
  const target = args[0]?.kind === 'drizzle-table' ? args[0].model : undefined
  if (name === 'from' && q.op === 'select' && !q.ready) next = {...next,table:target,ready:true}
  else if (['leftJoin','innerJoin','rightJoin','fullJoin'].includes(name) && q.op === 'select') {
    if (target) next.reads = [...q.reads,target]
    else next.problems = [...q.problems,'Cannot resolve the Drizzle table']
  } else if ((name === 'values' && q.op === 'create') || (name === 'set' && q.op === 'update')) next = {...next,ready:true,fields:args[0]}
  else if (q.op === 'create' && ['onConflictDoUpdate','onDuplicateKeyUpdate'].includes(name)) next.op = 'upsert'
  else if (q.op === 'create' && name === 'onConflictDoNothing') next.attempt = true
  else if (!['returning','where','orderBy','limit','offset','groupBy','having','$dynamic'].includes(name)) {
    walk.report(site,'Unknown Drizzle query method ' + name,frame)
    return [settle(frame,unknown)]
  }
  return [settle(frame,combine(next,args,frame))]
}
