import { Node } from 'ts-morph'
import { location } from '../project/compiler.js'
import type { Effects, Operation } from '../supabase/effects.js'
import { builderMethods } from './supabase-methods.js'
import { describe, queryDetail } from './teaching.js'
import type { Walker } from './walker.js'
import { alternatives, capabilities, clone, empty, external, promise, settle, shape, type Frame, type Value } from './values.js'

/** A query builder. The real one changes itself and returns itself, so every alias shares one record. */
export interface Query {
  site: Node
  schema: string
  name: string
  op: 'select' | 'count' | 'create' | 'update' | 'upsert' | 'delete' | 'rpc'
  data?: Value
  columns: Value[]
  throws: boolean
  sent: boolean
  discarded: boolean
}

export type Ref =
  | { at: 'client'; schema?: string }
  | { at: 'auth'; path: string[] }
  | { at: 'table'; schema: string; name: string }
  | { at: 'query'; query: Query }
  | { at: 'method'; of: Ref; name: string }

const words = (list: string) => new Set(list.trim().split(/\s+/))

const verbs: Record<string, Query['op']> = { select: 'select', insert: 'create', update: 'update', upsert: 'upsert', delete: 'delete' }
const operations: Record<Query['op'], Operation[]> = {
  select: ['select'], count: ['select'], create: ['insert'], update: ['update'], upsert: ['insert', 'update'], delete: ['delete'], rpc: [],
}

const authReads = words(`
  getUser getSession getClaims getUserIdentities signInWithOAuth startAutoRefresh stopAutoRefresh initialize dispose
  admin.getUserById admin.listUsers
`)
// What each change can do to the auth tables, so that triggers and cascades there are followed.
const create = { users: ['insert', 'update'], sessions: ['insert'], identities: ['insert', 'update'] } as const
const login = { users: ['update'], sessions: ['insert', 'update'], identities: ['update'] } as const
const change = { users: ['update'], sessions: ['update', 'delete'], identities: [] } as const
const authChanges: Record<string, Record<'users' | 'sessions' | 'identities', readonly Operation[]>> = {
  signUp: create, signInWithOtp: create, signInAnonymously: create, signInWithIdToken: create, signInWithSSO: create,
  signInWithWeb3: create, exchangeCodeForSession: create, verifyOtp: create, linkIdentity: create,
  signInWithPassword: login, signInWithPasskey: login, setSession: login, refreshSession: login, reauthenticate: login,
  updateUser: { users: ['update'], sessions: ['update', 'delete'], identities: ['insert', 'update'] },
  resend: change, resetPasswordForEmail: change, registerPasskey: change,
  unlinkIdentity: { users: ['update'], sessions: [], identities: ['delete'] },
  signOut: { users: [], sessions: ['delete'], identities: [] },
  'admin.signOut': { users: [], sessions: ['delete'], identities: [] },
  'admin.createUser': create, 'admin.inviteUserByEmail': create, 'admin.generateLink': create,
  'admin.updateUserById': { users: ['update'], sessions: ['update', 'delete'], identities: ['insert', 'update'] },
  'admin.deleteUser': { users: ['update', 'delete'], sessions: ['delete'], identities: ['delete'] },
}

const wrap = (ref: Ref): Value => ({ kind: 'supabase', ref })

export function sameRef(left: Ref, right: Ref): boolean {
  switch (left.at) {
    case 'client': return right.at === left.at && left.schema === right.schema
    case 'auth': return right.at === left.at && left.path.join('.') === right.path.join('.')
    case 'table': return right.at === left.at && left.schema === right.schema && left.name === right.name
    case 'query': return right.at === left.at && left.query === right.query
    case 'method': return right.at === left.at && left.name === right.name && sameRef(left.of, right.of)
  }
}

function literals(value: Value | undefined): string[] | undefined {
  if (!value) return
  const items = alternatives(value)
  return items.every(item => item.kind === 'primitive' && typeof item.value === 'string')
    ? items.map(item => (item as { value: string }).value) : undefined
}

export function newClient(walk: Walker, args: Value[], site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  if (args.some(arg => capabilities(arg, frame))) walk.reportData(site, 'client.escapes', 'A client is passed into another Supabase client', frame)
  let schema: string | undefined = 'public'
  const options = args[2]
  if (options && options !== empty) {
    const fields = shape(options, frame)
    const db = fields?.get('db')
    if (!fields) schema = undefined
    else if (db) {
      const inner = shape(db, frame)
      const named = inner?.get('schema')
      const found = named && literals(named)
      schema = !inner ? undefined : !named ? 'public' : found?.length === 1 ? found[0] : undefined
    }
  }
  return [settle(frame, wrap({ at: 'client', schema }))]
}

export function supabaseMember(walk: Walker, ref: Ref, key: string | undefined, site: Node, frame: Frame): Frame[] {
  walk.covered.add(site)
  const name = key ?? '[dynamic]'
  if (ref.at === 'client' && name === 'auth') return [settle(frame, wrap({ at: 'auth', path: [] }))]
  if (ref.at === 'auth' && (name === 'admin' || name === 'mfa')) return [settle(frame, wrap({ at: 'auth', path: [...ref.path, name] }))]
  return [settle(frame, wrap({ at: 'method', of: ref, name }))]
}

export function supabaseCall(walk: Walker, ref: Ref, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[] {
  function unclear(reason: string): Frame[] {
    walk.reportData(site, 'supabase.query', reason + '. It may read or write data', frame)
    return [settle(frame, external)]
  }
  if (ref.at !== 'method') return unclear('A Supabase object is called as a function')
  walk.covered.add(site)
  const { of, name } = ref

  if (of.at === 'query' && name === 'then') {
    return sendQuery(walk, of.query, frame).flatMap(path => path.kind !== 'next' ? [path]
      : walk.invoke({ kind: 'method', receiver: promise(path, path.value), name }, args, site, path, observe))
  }
  if (args.some(arg => capabilities(arg, frame))) return unclear('A client or query is passed to Supabase ' + name)

  switch (of.at) {
    case 'client': {
      const names = literals(args[0])
      if (name === 'schema') {
        if (names?.length === 1) return [settle(frame, wrap({ at: 'client', schema: names[0] }))]
        return unclear("The Supabase schema can't be resolved")
      }
      if (name !== 'from' && name !== 'rpc') return unclear(`Supabase ${name} isn't read`)
      const schema = of.schema
      if (!schema) return unclear("The Supabase client's schema can't be resolved")
      if (!names) return unclear(name === 'from' ? "The table name can't be resolved" : "The database function name can't be resolved")
      const items = names.map(item => wrap(name === 'from' ? { at: 'table', schema, name: item }
        : { at: 'query', query: newQuery(walk, site, frame, { schema, name: item, op: 'rpc', columns: [] }) }))
      return [settle(frame, items.length === 1 ? items[0] : { kind: 'alternatives', items })]
    }
    case 'table': {
      const verb = Object.hasOwn(verbs, name) ? verbs[name] : undefined
      if (!verb) return unclear(`Supabase table method ${name} isn't read`)
      const reading = verb === 'select'
      const options = args[1] && shape(args[1], frame)
      const head = options ? options.get('head') : undefined
      const query = newQuery(walk, site, frame, {
        schema: of.schema, name: of.name,
        op: reading && head?.kind === 'primitive' && head.value === true ? 'count' : verb,
        columns: reading && args[0] ? [args[0]] : [],
        ...(!reading && verb !== 'delete' && args[0] && { data: args[0] }),
      })
      return [settle(frame, wrap({ at: 'query', query }))]
    }
    case 'query': {
      if (!builderMethods.has(name)) return unclear(`Supabase query method ${name} isn't read`)
      if (name === 'select') of.query.columns.push(...args.slice(0, 1))
      if (name === 'throwOnError') of.query.throws = true
      return [settle(frame, wrap(of))]
    }
    case 'auth':
      return authCall(walk, [...of.path, name].join('.'), site, frame)
    case 'method':
      return unclear(`Supabase ${fullName(of)}.${name} isn't read`)
  }
}

function fullName(ref: Ref): string {
  return ref.at === 'method' ? (ref.of.at === 'method' ? fullName(ref.of) + '.' : '') + ref.name : ''
}

function newQuery(walk: Walker, site: Node, frame: Frame, init: Pick<Query, 'schema' | 'name' | 'op' | 'columns' | 'data'>): Query {
  const query: Query = { ...init, site, throws: false, sent: false, discarded: neverSent(site) }
  walk.builtQueries.push(query)
  if (query.discarded) walk.flow.step(site, 'external', 'Query never sent', frame, { call: { module: 'supabase', name: 'never sent' } })
  return query
}

/** A chain that is a whole statement, with no await and no then, is never sent. */
function neverSent(site: Node) {
  let node = site
  for (let parent = node.getParent(); parent; parent = node.getParent()) {
    if (Node.isPropertyAccessExpression(parent) && parent.getExpression() === node) {
      if (!builderMethods.has(parent.getName())) return false
    } else if (Node.isExpressionStatement(parent)) {
      return true
    } else if (!(Node.isCallExpression(parent) && parent.getExpression() === node) && !Node.isParenthesizedExpression(parent)
      && !Node.isAsExpression(parent) && !Node.isNonNullExpression(parent) && !Node.isVoidExpression(parent)) {
      return false
    }
    node = parent
  }
  return false
}

export function queryValue(value: Value): Query | undefined {
  return value.kind === 'supabase' && value.ref.at === 'query' ? value.ref.query : undefined
}

function beyond(walk: Walker, site: Node, frame: Frame, effects: Effects) {
  for (const table of effects.reads) walk.flow.mayRead.add(table)
  for (const { table, op, via } of effects.writes) walk.flow.write(site, table, op, frame, undefined, { via })
  // One unknown at a call is enough, and the first reason is the nearest cause.
  const problem = effects.problems[0]
  if (problem) walk.reportData(site, 'supabase.schema', problem.reason + (problem.file ? ` (${problem.file}:${problem.line})` : ''), frame)
}

export function sendQuery(walk: Walker, query: Query, frame: Frame): Frame[] {
  const { site, schema, name, op } = query
  const catalog = walk.context.supabase
  const key = schema + '.' + name
  query.sent = true
  walk.covered.add(site)
  walk.dependencySources.add(site.getSourceFile())
  const failure = query.throws && frame.capture ? clone(frame) : undefined

  let id: string | undefined
  if (op === 'rpc') {
    walk.flow.step(site, 'external', 'rpc ' + name, frame, { call: { module: 'supabase', name: 'rpc', literal: name } })
    beyond(walk, site, frame, catalog.rpc(schema, name))
  } else {
    const model = catalog.label(key)
    if (op === 'select' || op === 'count') {
      id = walk.flow.read(site, model, op, frame, { attempt: true })
    } else {
      const { data } = query
      const detail = data && describe(() => queryDetail('create', [{ kind: 'object', props: new Map([['data', data]]) }], frame))
      id = walk.flow.write(site, model, op, frame, detail, { attempt: true })
    }
    beyond(walk, site, frame, catalog.effects(key, operations[op]))
    if (query.columns.length && op !== 'select' && op !== 'count') beyond(walk, site, frame, catalog.effects(key, ['select']))
  }

  for (const value of query.columns) {
    const selected = value === empty ? [] : literals(value)
    if (!selected) {
      walk.reportData(site, 'supabase.query', "The selected columns can't be resolved, so the query may read other tables", frame)
      continue
    }
    for (const columns of selected) {
      const tables = catalog.embedded(op === 'rpc' ? undefined : key, columns)
      if (!tables) walk.reportData(site, 'supabase.query', "An embedded table in select can't be resolved from your SQL files", frame)
      for (const table of tables ?? []) {
        walk.flow.read(site, catalog.label(table), 'include', frame, { relatedTo: id })
        beyond(walk, site, frame, catalog.effects(table, ['select']))
      }
    }
  }

  const sent = [settle(frame, external)]
  if (failure) sent.push({ ...failure, kind: 'throw', predecessors: frame.predecessors, value: external })
  return sent
}

/** Sends every query inside an awaited or returned value. */
export function sendValue(walk: Walker, frame: Frame): Frame[] {
  const items = alternatives(frame.value)
  if (!items.some(queryValue)) return [frame]
  return items.flatMap(item => {
    const path = settle(items.length === 1 ? frame : clone(frame), item)
    const query = queryValue(item)
    return query ? sendQuery(walk, query, path) : [path]
  })
}

/** Promise.all and friends send the builders they are given. */
export function sendArguments(walk: Walker, method: string, args: Value[], frame: Frame): { frame: Frame; args: Value[] } {
  const first = args[0]
  const list = method !== 'resolve' && first?.kind === 'array'
  const items = list ? [...first.entries, ...(frame.objects.get(first)?.values() ?? [])] : first && method === 'resolve' ? [first] : []
  if (!items.some(item => alternatives(item).some(queryValue))) return { frame, args }
  let path = frame
  const sent: Value[] = []
  for (const item of items) {
    const choices = alternatives(item)
    for (const choice of choices) {
      const query = queryValue(choice)
      if (!query) continue
      // With several choices, only one is sent, so none of them is certain.
      const start = choices.length === 1 ? path : clone(path)
      const done = sendQuery(walk, query, start)
      if (choices.length === 1) path = done[0]
    }
    sent.push(choices.some(queryValue) ? external : item)
  }
  return { frame: path, args: [list ? { kind: 'array', entries: sent, open: first.open } : sent[0], ...args.slice(1)] }
}

function authCall(walk: Walker, method: string, site: Node, frame: Frame): Frame[] {
  const call = { module: 'supabase', name: 'auth.' + method }
  const effects = Object.hasOwn(authChanges, method) ? authChanges[method] : undefined
  if (effects) {
    walk.flow.write(site, 'Supabase Auth', 'auth', frame, undefined, { attempt: true })
    for (const table of ['users', 'sessions', 'identities'] as const) {
      if (effects[table].length) beyond(walk, site, frame, walk.context.supabase.effects('auth.' + table, effects[table]))
    }
  } else if (authReads.has(method)) {
    walk.flow.step(site, 'external', call.name, frame, { call })
    // These refresh an expired session, which updates the auth tables.
    if (method === 'getUser' || method === 'getSession' || method === 'getClaims') {
      walk.flow.sessions.reads.set(site,'supabase')
      beyond(walk, site, frame, walk.context.supabase.effects('auth.sessions', ['update']))
      beyond(walk, site, frame, walk.context.supabase.effects('auth.users', ['update']))
    }
  } else {
    walk.reportData(site, 'supabase.query', `Supabase auth.${method} isn't read. It may read or write data`, frame)
    return [settle(frame, external)]
  }
  return [settle(frame, promise(frame, external))]
}

/** A query the scan built but didn't see sent could still be sent by code it lost track of. */
export function reportUnsent(walk: Walker) {
  const sent = new Set(walk.builtQueries.filter(query => query.sent).map(query => query.site))
  for (const query of walk.builtQueries) {
    if (query.discarded || sent.has(query.site)) continue
    sent.add(query.site)
    walk.reportData(query.site, 'query.sent', `A Supabase query is built here, and the scan didn't see whether it is sent (${location(query.site).file})`)
  }
}
