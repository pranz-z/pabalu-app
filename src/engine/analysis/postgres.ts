import type { Node } from 'ts-morph'
import { location } from '../project/compiler.js'
import type { QueryEffects } from '../supabase/effects.js'
import { alternatives, clone, empty, external, promise, settle, type Frame, type Value } from './values.js'
import type { Walker } from './walker.js'

type Client = Extract<Value, { kind: 'postgres' }>
type Deferred = Extract<Value, { kind: 'postgres-query' }>

export function postgresCall(walk: Walker, client: Client, method: string, args: Value[], site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  if (client.mode !== 'http' && !args.length) {
    if (method === 'connect') {
      const value: Value = client.mode === 'pool' ? { kind: 'postgres', mode: 'client' } : empty
      return [settle(frame, promise(frame, value))]
    }
    if (method === 'end') return [settle(frame, promise(frame, empty))]
  }
  if (client.mode === 'client' && method === 'release' && args.length <= 1 && !args.some(arg => arg.kind === 'fn')) {
    return [settle(frame, empty)]
  }
  const [event, callback] = args
  if (client.mode === 'pool' && method === 'on' && args.length === 2 &&
    event.kind === 'primitive' && event.value === 'error' &&
    alternatives(callback).every(value => value.kind === 'fn')) {
    // Pool error events can run independently of the request that registers a listener.
    walk.invoke(callback, [external, external], site, clone(frame, { edge: 'if the pool emits an error', capture: false }), false)
    return [settle(frame, client)]
  }
  const catalog = walk.context.postgres
  if (method !== 'query' || !catalog) {
    walk.reportData(site, 'postgres.query', 'Unresolved PostgreSQL client method may read or write data', frame)
    return [settle(frame, external)]
  }
  walk.usedPostgres = true
  walk.rawSqlCovered.add(site)
  if (args.slice(1).some(arg => alternatives(arg).some(item => item.kind === 'fn'))) {
    walk.reportData(site, 'postgres.query', "Pabalu doesn't follow PostgreSQL query callbacks", frame)
    return [settle(frame, external)]
  }
  return walk.dispatch(site, args[0] ?? external, frame, (text, path) => {
    if (text.kind !== 'primitive' || typeof text.value !== 'string') {
      walk.reportData(site, 'postgres.query', "Pabalu couldn't resolve the PostgreSQL SQL text", path)
      return [settle(path, promise(path, external))]
    }
    if (text.sqlOrigin) walk.rawSqlCovered.add(text.sqlOrigin)
    const effects = catalog.query(text.value, location(site))
    if (client.mode === 'http') {
      if (!walk.deferredPostgres.has(site)) walk.deferredPostgres.set(site, false)
      return [settle(path, { kind: 'postgres-query', site, effects })]
    }
    return execute(walk, site, effects, path).map(outcome =>
      settle({ ...outcome, kind: 'next' }, promise(outcome, external, outcome.kind === 'throw')))
  })
}

export function observePostgres(walk: Walker, query: Deferred, frame: Frame) {
  walk.deferredPostgres.set(query.site, true)
  return execute(walk, query.site, query.effects, frame)
}

function execute(walk: Walker, site: Node, effects: QueryEffects, frame: Frame): Frame[] {
  const failure = frame.capture && clone(frame, { kind: 'throw', value: external, edge: 'query failed' })
  for (const model of effects.directReads) walk.flow.read(site, model, 'select', frame)
  for (const { table, op } of effects.directWrites) walk.flow.write(site, table, op, frame, undefined, { postgres: true })
  for (const model of effects.reads) walk.flow.mayRead.add(model)
  for (const { table, op, via } of effects.writes) walk.flow.write(site, table, op, frame, undefined, { via })
  if (effects.problems.length) walk.reportData(site, 'postgres.query', effects.problems.map(problem =>
    problem.reason + (problem.file && (problem.file !== location(site).file || problem.line !== location(site).line) ? ` (${problem.file}:${problem.line})` : '')).join('. '), frame)
  return failure ? [settle(frame, external), failure] : [settle(frame, external)]
}
