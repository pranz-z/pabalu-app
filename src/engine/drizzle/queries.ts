import { Node } from 'ts-morph'
import type { Walker } from '../analysis/walker.js'
import { alternatives, clone, data, external, promise, properties, settle, unknown, type Frame, type Value } from '../analysis/values.js'
import { describe, queryDetail, withDisplayFrame } from '../analysis/teaching.js'
import { transactionDisplay } from '../analysis/queries.js'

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
  ctes?: Value[]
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
export function drizzleCall(walk: Walker, client: Client, method: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  walk.covered.add(site)
  if (method === 'rollback' && client.transaction) return [walk.stop(site,frame,'tx.rollback()')]
  if (method === 'transaction') {
    const display = transactionDisplay(walk,site,'transaction',frame)
    if (args[0]?.kind === 'fn') return withDisplayFrame(frame,display,displayFrames =>
      walk.invoke(args[0],[{...client,transaction:true}],site,{...frame,displayFrames},observe).map(path => ({...path,displayFrames:frame.displayFrames})))
    walk.reportData(site, 'drizzle.query', 'Cannot resolve the Drizzle transaction callback',frame)
    return [settle(frame,unknown)]
  }
  if (method === 'batch') {
    const batch = args[0]
    if (batch?.kind !== 'array' || batch.open || frame.objects.has(batch)) {
      walk.reportData(site, 'drizzle.query', 'Cannot resolve the Drizzle batch',frame)
      return [settle(frame,unknown)]
    }
    let paths = [frame]
    for (const q of batch.entries) {
      if (q.kind !== 'drizzle-query') { walk.reportData(site, 'drizzle.query', 'Cannot resolve a Drizzle batch query',frame); continue }
      paths = paths.flatMap(path => path.kind === 'next' ? executeDrizzle(walk,q,path) : [path])
    }
    return paths.map(path => settle({...path,kind:'next'},promise(path,data,path.kind === 'throw')))
  }
  if (['execute','run','all','get'].includes(method)) {
    walk.rawSqlCovered.add(site)
    if (!args.some(arg => arg.kind === 'drizzle-sql')) walk.reportData(site, 'drizzle.raw-sql', "Pabalu doesn't follow Drizzle raw SQL",frame)
    return [settle(frame,unknown)]
  }
  if (method === '$with' && args[0]?.kind === 'primitive' && typeof args[0].value === 'string') return [settle(frame,{kind:'drizzle-cte-name'})]
  if (method === 'with' && args.every(arg => arg.kind === 'drizzle-cte')) return [settle(frame,{...client,ctes:args})]
  const select = ['select','selectDistinct','selectDistinctOn'].includes(method)
  const op = select ? 'select' : method === 'insert' ? 'create' : method === 'update' || method === 'delete' ? method : undefined
  if (!op) {
    walk.reportData(site, 'drizzle.query', 'Unknown Drizzle client method ' + method,frame)
    return [settle(frame,unknown)]
  }
  const table = !select && args[0]?.kind === 'drizzle-table' ? args[0].model : undefined
  return [settle(frame,combine({kind:'drizzle-query',op,site,sqlite:client.sqlite,table,ctes:client.ctes,reads:[],problems:[],ready:op === 'delete'},args,frame))]
}
export function executeDrizzle(walk: Walker, q: Builder, frame: Frame, site: Node = q.site): Frame[] {
  const failure = frame.capture && clone(frame,{kind:'throw',value:external,edge:'query failed'})
  if (!q.table) walk.reportData(site, 'drizzle.query', 'Cannot resolve the Drizzle table',frame)
  else if (!q.ready) walk.reportData(site, 'drizzle.query', 'Incomplete Drizzle query',frame)
  else {
    if (q.op === 'select') walk.flow.read(site,q.table,'select',frame)
    else {
      const opts: Value = { kind:'object',props:new Map(q.fields ? [['data',q.fields]] : []) }
      walk.flow.write(site,q.table,q.op,frame,describe(() => queryDetail(q.op,[opts],frame)),q.attempt ? {attempt:true} : {})
    }
    for (const model of new Set(q.reads)) walk.flow.read(site,model,'select',frame)
  }
  for (const reason of new Set(q.problems)) walk.reportData(site,'drizzle.query',reason,frame)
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
  if (name === 'from' && q.op === 'select' && !q.ready) {
    const cte = args[0]?.kind === 'drizzle-cte' && q.ctes?.includes(args[0]) ? args[0].query : undefined
    next = {...next,table:cte ? cte.table : target,ready:cte ? cte.ready : true,reads:[...next.reads,...(cte?.reads ?? [])],problems:[...next.problems,...(cte?.problems ?? [])]}
  }
  else if (['leftJoin','innerJoin','rightJoin','fullJoin'].includes(name) && q.op === 'select') {
    if (target) next.reads = [...q.reads,target]
    else next.problems = [...q.problems,'Cannot resolve the Drizzle table']
  } else if ((name === 'values' && q.op === 'create') || (name === 'set' && q.op === 'update')) next = {...next,ready:true,fields:args[0]}
  else if (q.op === 'create' && ['onConflictDoUpdate','onDuplicateKeyUpdate'].includes(name)) next.op = 'upsert'
  else if (q.op === 'create' && name === 'onConflictDoNothing') next.attempt = true
  else if (!['returning','where','orderBy','limit','offset','groupBy','having','$dynamic'].includes(name)) {
    walk.reportData(site, 'drizzle.query', 'Unknown Drizzle query method ' + name,frame)
    return [settle(frame,unknown)]
  }
  return [settle(frame,combine(next,args,frame))]
}

export function relationalQuery(walk: Walker, receiver: Extract<Value,{kind:'drizzle-relational'}>, name: string, args: Value[], site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  if (!['findFirst','findMany'].includes(name)) {
    walk.reportData(site, 'drizzle.query', 'Unknown Drizzle relational method ' + name,frame)
    return [settle(frame,unknown)]
  }
  const q: Builder = {kind:'drizzle-query',site,op:'select',table:receiver.model,sqlite:receiver.sqlite,reads:[],problems:[],ready:true}
  function includes(model: string, options: Value, depth: number) {
    if (options.kind !== 'object' || options.open || depth >= 24) { q.problems.push('Cannot resolve the Drizzle query options'); return }
    const withs = properties(options,frame).get('with')
    if (!withs) return
    if (withs.kind !== 'object' || withs.open) { q.problems.push('Cannot resolve the Drizzle relations requested'); return }
    for (const [key,value] of properties(withs,frame)) {
      if (value.kind === 'primitive' && !value.value) continue
      const target = walk.context.drizzle?.relationMap.get(model)?.get(key)
      if (!target || !(value.kind === 'object' || (value.kind === 'primitive' && value.value === true))) { q.problems.push('Cannot resolve Drizzle relation ' + key); continue }
      q.reads.push(target)
      if (value.kind === 'object') includes(target,value,depth + 1)
    }
  }
  if (args[0] && q.table) includes(q.table,args[0],0)
  return [settle(frame,combine(q,args,frame))]
}
