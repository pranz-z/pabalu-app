import { framesFor, isMobile, type Feature, type FlowNode, type ProjectFacts, type QueryField, type Write } from '../shared/index.js'
import type { Concept } from './glossary.js'

export function humanName(name: string) {
  const words = name.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase()
  return words ? words[0].toUpperCase() + words.slice(1) : 'Unnamed feature'
}

export function featureName(feature: Feature) {
  if (feature.kind === 'page-render') return 'Render ' + feature.route
  if (feature.kind === 'layout-render') return 'Render layout at ' + feature.route
  if (feature.kind === 'metadata') return 'Generate metadata at ' + feature.route
  return feature.method && feature.route ? feature.method + ' ' + feature.route
    : humanName(feature.name).replace(/ action$/i, '')
}

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const sentence = (text: string) => /[.!?]["”]?$/.test(text) ? text : text + '.'
export const list = (items: string[]) => new Intl.ListFormat('en', { style: 'long', type: 'conjunction' }).format([...new Set(items)])
export const countOf = (count: number, unit: string) => count + ' ' + unit + (count === 1 ? '' : 's')

export function entryHeadline(feature: Feature) {
  if (feature.kind === 'page-render') return 'The app renders ' + feature.route
  if (feature.kind === 'layout-render') return 'The app renders the layout at ' + feature.route
  if (feature.kind === 'metadata') return 'The app generates metadata at ' + feature.route
  if (feature.kind === 'screen-load') return 'A screen opens: ' + humanName(feature.name.replace(/ loads$/, ''))
  if (feature.kind === 'screen-action') {
    const tapped = feature.triggers.find(trigger => trigger.label)?.label
    return tapped ? 'Someone taps ' + tapped : 'Someone uses the screen: ' + featureName(feature)
  }
  if (feature.route && feature.method) return 'A request arrives: ' + featureName(feature)
  const submit = feature.triggers.find(trigger => trigger.kind === 'action' || trigger.kind === 'formAction')
  if (submit) return 'Someone submits ' + (submit.label ?? featureName(feature))
  if (feature.triggers.some(trigger => trigger.kind === 'event')) return 'A page event starts ' + featureName(feature)
  if (feature.triggers.some(trigger => trigger.kind === 'call')) return 'The app calls ' + featureName(feature)
  return 'Run ' + featureName(feature)
}

function quoted(message: string) {
  return JSON.stringify(message)
}

export function stopDetail(node: FlowNode) {
  return node.stopTarget ?? node.text.match(/^(?:(?:new\s+)?(?:Error|TypeError|RangeError)|(?:permanentRedirect|redirect))\(\s*(['"])(.*?)\1\s*\)$/s)?.[2] ?? node.text
}

export function stopHeadline(node: FlowNode) {
  const text = node.text, detail = stopDetail(node)
  if (/^(?:permanentRedirect|redirect)\(/.test(text)) return detail === text ? 'Redirect to the destination in code' : 'Go to ' + detail
  if (text.startsWith('notFound(')) return 'Return a not-found response'
  if (text.startsWith('forbidden(')) return 'Deny access'
  if (text.startsWith('unauthorized(')) return 'Require authorization'
  if (text === 'return') return node.stopValue === 'null' ? 'Return no value' : node.stopValue !== undefined ? 'Return an error result' : 'Return from this function'
  if (text === 'complete') return 'Finish this path'
  if (text === 'Call may throw') return node.call?.name ? 'If ' + node.call.name + ' throws' : 'If the call throws'
  return detail === text ? 'Throw the error shown in code' : 'Raise an error: ' + detail
}

export function plumbing(node: FlowNode) {
  return node.kind === 'external' && !!node.call?.plumbing
}

export function errorConstructor(node: FlowNode) {
  return plumbing(node) && /Error$/.test(node.call!.name)
}

export function stopConsequence(feature: Feature, node: FlowNode) {
  const caught = feature.edges.some(edge => edge.from === node.id && edge.label === 'catch')
  const detail = stopDetail(node)
  if (caught) return node.text === 'Call may throw' ? 'Continues in the error handler if this call throws'
    : detail === node.text ? 'Continues in the error handler' : 'Passes ' + quoted(detail) + ' to the error handler'
  if (/^(?:permanentRedirect|redirect)\(/.test(node.text)) {
    return detail === node.text ? 'Redirects to the destination in code' : 'Goes to ' + detail
  }
  if (detail !== node.text) return 'Raises an error: ' + detail
  if (node.text === 'return' && node.stopValue !== undefined) return node.stopValue === 'null' ? 'Returns null' : 'Returns an error result: ' + node.stopValue
  return ({
    return: 'Returns from this function', complete: 'Finishes this path', 'Call may throw': 'This call may throw',
  } as Record<string, string>)[node.text] ?? upper(stopHeadline(node).replace(/^Return\b/, 'Returns').replace(/^Throw\b/, 'Throws').replace(/^Deny\b/, 'Denies').replace(/^Require\b/, 'Requires'))
}

export type Guard = { stop: FlowNode; when: 'true' | 'false'; path: string[] }

export function flowFacts(feature: Feature) {
  const nodes = new Map(feature.nodes.map(node => [node.id, node]))
  const outgoing = new Map<string, Feature['edges']>()
  const incoming = new Map<string, Feature['edges']>()
  for (const edge of feature.edges) {
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, [])
    outgoing.get(edge.from)!.push(edge)
    if (!incoming.has(edge.to)) incoming.set(edge.to, [])
    incoming.get(edge.to)!.push(edge)
  }
  return { nodes, outgoing, incoming }
}

export function guardFor(feature: Feature, check: FlowNode, facts = flowFacts(feature)): Guard | undefined {
  if (check.kind !== 'check' || check.checkMode !== undefined) return
  const branches = facts.outgoing.get(check.id) ?? []
  if (new Set(branches.map(edge => edge.to)).size !== branches.length) return
  for (const edge of branches) {
    if (edge.label !== 'true' && edge.label !== 'false') continue
    const path: string[] = []
    let id = edge.to
    while (id !== check.id && !path.includes(id)) {
      const node = facts.nodes.get(id)
      if (!node) break
      path.push(id)
      if (node.kind === 'stop' && node.text !== 'complete' && node.text !== 'Call may throw') {
        // A caught error or local return may continue through other code.
        if ((facts.outgoing.get(id) ?? []).length === 0 || facts.outgoing.get(id)?.every(edge => edge.label === 'catch')) {
          return { stop: node, when: edge.label, path }
        }
        break
      }
      const next = (facts.outgoing.get(id) ?? []).filter(edge => facts.nodes.get(edge.to)?.text !== 'Call may throw')
      if (!errorConstructor(node) || next.length !== 1 || next[0].label) break
      id = next[0].to
    }
  }
}

export const branchCondition = (node: FlowNode, label: 'true' | 'false') => label === 'true' ? node.condition?.yes : node.condition?.no

const writeVerbs: Record<string, [string, string]> = {
  create: ['Create a', 'creates a'], createMany: ['Create', 'creates'], createManyAndReturn: ['Create and return', 'creates and returns'],
  update: ['Update the', 'updates the'], updateMany: ['Update matching', 'updates matching'], updateManyAndReturn: ['Update and return matching', 'updates and returns matching'],
  upsert: ['Create or update a', 'creates or updates a'], delete: ['Delete the', 'deletes the'], deleteMany: ['Delete matching', 'deletes matching'],
}

const baseVerbs: Record<string, string> = { create: 'create', update: 'update', upsert: 'create or update', delete: 'delete', auth: 'change' }
const causes = { cascade: ' (cascade)', trigger: ' (trigger)', function: ' (database code)' }

/** Wording for writes that may not happen: attempts, and what the database adds by itself. */
function hedged(write: { op?: string; attempt?: boolean; postgres?: true; via?: Write['via'] }) {
  const verb = baseVerbs[write.op ?? ''] ?? 'change'
  if (write.via) return (write.via === 'function' ? 'may ' : 'may also ') + verb
  return write.attempt || write.postgres ? 'tries to ' + verb : undefined
}

/** Firestore and MongoDB store documents, not rows. */
const rows = (node: FlowNode) => node.store ? ' documents' : ' rows'
const row = (node: FlowNode) => node.store ? ' document' : ' row'

function hedgedObject(node: FlowNode) {
  return node.op === 'auth' ? node.model! : (node.model ?? 'database') + rows(node)
}

function writeObject(node: FlowNode) {
  return (node.model ?? 'database') + (node.op?.includes('Many') ? rows(node) : row(node))
}

function matching(node: FlowNode) {
  const keys = node.query?.matchFields ?? []
  if (node.query?.complexMatch) return keys.length ? ' with filters on ' + list(keys) : ' using the filters in code'
  return keys.length ? ' where ' + list(keys) + (keys.length === 1 ? ' matches' : ' match') : ''
}

function literalFilters(node: FlowNode) {
  const clauses = Object.entries(node.query?.matchValues ?? {}).map(([field, value]) => field + ' must equal ' + JSON.stringify(value))
  return clauses.length ? '. For this query, ' + list(clauses) : ''
}

function changes(fields: QueryField[]) {
  return list(fields.map(({ name, value, increment }) => increment !== undefined
    ? name + ' by ' + (increment < 0 ? 'subtracting ' : 'adding ') + Math.abs(increment)
    : value !== undefined ? name + ' to ' + JSON.stringify(value) : name))
}

function queryTitle(feature: Feature, node: FlowNode) {
  const model = node.model ?? 'database'
  const includes = feature.nodes.filter(item => item.relatedTo === node.id && item.op === 'include').map(item => item.model!)
  const related = includes.length ? ' (with their ' + list(includes) + ' rows)' : ''
  const keys = node.query?.matchFields ?? []
  if (node.kind === 'read') {
    if (node.relatedTo || ['include', 'select', 'where', 'orderBy'].includes(node.op ?? '')) return ({
      include: 'Load related ', select: 'Select fields from ', where: 'Filter using related ', orderBy: 'Sort using related ',
    }[node.op as string] ?? 'Read ') + model + rows(node)
    if (node.op === 'count') return 'Count ' + model + rows(node) + matching(node)
    if (node.op === 'groupBy') return 'Group ' + model + rows(node) + matching(node)
    if (node.op === 'aggregate') return 'Calculate statistics for ' + model + rows(node) + matching(node)
    if (keys.length && !node.query?.complexMatch && (node.op?.startsWith('findUnique') || node.op?.startsWith('findFirst'))) {
      return (node.op.startsWith('findFirst') ? 'Find the first ' : 'Find one ') + model + ' by ' + list(keys) + related
    }
    return 'Look up ' + (node.op?.startsWith('findUnique') ? 'the ' + model : model + rows(node)) + related + matching(node)
  }
  if (node.via) return upper(hedged(node)!) + ' ' + hedgedObject(node) + causes[node.via]
  if (node.attempt || node.postgres) return upper(hedged(node)!.replace(/^tries/, 'try')) + ' ' + hedgedObject(node)
  const fields = node.query?.fields ?? []
  if (node.op === 'update') {
    const edits = fields.flatMap(({ name, value, increment }) => {
      if (name === 'status' && typeof value === 'string') return ['Mark ' + model + ' as ' + value]
      if (increment !== undefined) return [increment < 0 ? 'Subtract ' + -increment + ' from ' + model + '.' + name
        : 'Add ' + increment + ' to ' + model + '.' + name]
      return []
    })
    if (edits.length && edits.length === fields.length) return edits.map((edit, index) => index ? lower(edit) : edit).join(' and ')
    if (fields.length) return 'Update ' + list(fields.map(field => model + '.' + field.name))
  }
  return (writeVerbs[node.op ?? '']?.[0] ?? 'Change the') + ' ' + writeObject(node)
}

function externalTitle(node: FlowNode) {
  const { name, module, literal } = node.call ?? { name: node.text.split('(')[0] }
  if (module === 'next-auth') {
    if (name === 'auth') return 'Get the session with NextAuth'
    if (name === 'signIn') return 'Sign in with NextAuth'
    if (name === 'signOut') return 'Sign out with NextAuth'
    return 'Run the NextAuth handler'
  }
  if (module === 'supabase') {
    if (name === 'rpc') return 'Call the database function ' + literal
    if (name === 'never sent') return 'Build a query that is never sent'
    if (name === 'auth.signInWithOAuth') return 'Get a sign-in link from Supabase Auth'
    if (name === 'auth.getUser' || name === 'auth.getSession' || name === 'auth.getClaims') return 'Check who is signed in with Supabase Auth'
    return 'Ask Supabase Auth: ' + name.replace(/^auth\./, '')
  }
  if (module === 'next/cache') {
    if (name === 'revalidatePath') return literal ? 'Refresh ' + literal : 'Refresh the requested path'
    if (name === 'revalidateTag' || name === 'updateTag') return literal ? 'Refresh cached data tagged ' + literal : 'Refresh tagged data'
  }
  if (module === 'cookies' && name === 'set') return literal ? 'Set the ' + literal + ' cookie' : 'Set a cookie'
  if (module === 'cookies' && name === 'delete') return literal ? 'Delete the ' + literal + ' cookie' : 'Delete a cookie'
  if ((module === 'bcryptjs' || module === 'bcrypt') && /^hash(?:Sync)?$/.test(name)) return 'Hash with ' + module
  if (module === 'Response' && name === 'json') return 'Return a JSON response'
  if (module === 'fetch' && literal) return 'Send a request to ' + literal
  const target = name === 'default' || name === '*' ? node.text.split('(')[0] || name : name
  return 'Call ' + target + (module && module !== target && module !== target.split('.')[0] ? ' from ' + module : '')
}

function transactionTitle(feature: Feature, node: FlowNode) {
  const writes = feature.nodes.filter(item => item.kind === 'write' && framesFor(feature, item).findLast(frame => frame.boundary === 'transaction')?.key === node.transactionKey)
  if (node.transactionSize !== undefined) return 'All-or-nothing: run ' + countOf(node.transactionSize, 'database operation') + ' together'
  const conditional = writes.some(item => feature.writes.some(write => write.model === item.model && write.op === item.op && write.conditional))
  const count = writes.length
  return count ? 'All-or-nothing: ' + (count === 1 ? 'the change commits as a unit' :
    conditional ? 'up to ' + count + ' changes commit together' : 'the next ' + count + ' changes succeed together')
    : 'All-or-nothing: run a database transaction'
}

export function stepHeadline(feature: Feature, node: FlowNode, facts = flowFacts(feature)): string {
  // An AI-read step is shown in the agent's own words, never as a template that reads like a parser fact.
  if (node.ai && node.kind !== 'entry') return node.text
  switch (node.kind) {
    case 'entry': return entryHeadline(feature)
    case 'check': {
      const guard = guardFor(feature, node, facts)
      if (guard) {
        const phrase = branchCondition(node, guard.when)
        const lead = (facts.outgoing.get(guard.stop.id) ?? []).some(edge => edge.label === 'catch') ? 'Handle an error if ' : 'Stop if '
        return phrase ? lead + phrase : lead.startsWith('Stop') ? 'Stop unless this check passes' : 'Handle an error from this check'
      }
      return node.condition?.yes ? upper(node.condition.yes) + '?' : (node.checkMode === 'nullish' ? 'Check for a missing value: ' : 'Evaluate ') + node.text.replace(/\s+/g, ' ')
    }
    case 'stop': return stopHeadline(node)
    case 'read': case 'write': return queryTitle(feature, node)
    case 'transaction': return transactionTitle(feature, node)
    case 'external': return externalTitle(node)
    case 'unknown': return 'Unknown effect at line ' + node.line
  }
}

function stepConcept(feature: Feature, node: FlowNode): Concept {
  switch (node.kind) {
    case 'entry': return feature.kind ? 'Control flow' : feature.route ? 'HTTP route' : 'Server action'
    case 'check': return 'Condition'
    case 'stop': return feature.edges.some(edge => edge.from === node.id && edge.label === 'catch') ? 'Error handler'
      : /^(?:permanentRedirect|redirect)\(/.test(node.text) ? 'Redirect' : 'Control flow'
    case 'read': return 'Database read'
    case 'write': return 'Database write'
    case 'transaction': return 'Transaction'
    case 'external': return 'External call'
    case 'unknown': return 'Unknown'
  }
}

export function explainStep(feature: Feature, node: FlowNode) {
  const title = stepHeadline(feature, node)
  if (node.ai) return { title, what: 'Your agent says: ' + sentence(node.text), rules: '', why: [] as string[], concept: stepConcept(feature, node) }
  const facts = flowFacts(feature)
  let what = '', rules = ''
  if (node.kind === 'entry') {
    what = feature.kind ? sentence(entryHeadline(feature)) : feature.route ? 'The app runs this handler when it receives ' + featureName(feature) + '.' :
      feature.triggers.length ? 'This server function starts from ' + list(feature.triggers.map(trigger => ({
        action: 'a form submission', formAction: 'a form button', event: 'a page event', call: 'another function', fetch: 'an HTTP request',
      })[trigger.kind])) + '.' : 'This server function is an entry point. No caller was found in the scanned files.'
  } else if (node.kind === 'check') {
    const guard = guardFor(feature, node, facts)
    if (guard) {
      const condition = branchCondition(node, guard.when) ?? '`' + node.text + '` is ' + guard.when
      const caught = facts.outgoing.get(guard.stop.id)?.some(edge => edge.label === 'catch')
      what = sentence('If ' + condition + ', the app ' + lower(stopConsequence(feature, guard.stop)))
      if (!caught && (facts.outgoing.get(node.id) ?? []).some(edge => edge.label !== guard.when)) what += ' Otherwise, it continues.'
      rules = caught ? 'The catch block can continue after this error.' : 'The stop ends this path through the function.'
    } else {
      what = node.condition?.yes ? 'The app tests whether ' + node.condition.yes + '.' : 'The app evaluates the expression shown below.'
      rules = (facts.outgoing.get(node.id) ?? []).flatMap(edge => {
        const target = facts.nodes.get(edge.to)
        return target && edge.label ? [sentence('On ' + ({ true: 'yes', false: 'no' }[edge.label] ?? edge.label) + ', the next step is “' + stepHeadline(feature, target, facts) + '”')] : []
      }).join(' ')
    }
  } else if (node.kind === 'stop') {
    what = node.text === 'Call may throw' && !facts.outgoing.get(node.id)?.length
      ? 'An exception from this call ends this path.' : sentence('It ' + lower(stopConsequence(feature, node)))
  } else if (node.kind === 'write' && node.via) {
    what = 'The database ' + hedged(node) + ' ' + hedgedObject(node) + causes[node.via]
    rules = 'This comes from your SQL files. It depends on the data, and on the live database matching those files.'
  } else if (node.kind === 'write' && (node.attempt || node.postgres)) {
    what = 'It ' + hedged(node) + ' ' + hedgedObject(node)
    const data = (node.query?.fields ?? []).filter(field => !field.optional)
    if (data.length) what += (node.op === 'update' ? ', changing ' : ' with ') + changes(data)
    const write = feature.writes.find(write => write.model === node.model && write.op === node.op && !write.via)
    rules = (write?.conditional ? 'It is attempted on some successful paths. ' : 'It is attempted on every successful path. ') +
      (node.postgres ? 'The statement may match no rows, or a transaction can roll it back.'
        : node.op === 'auth' ? 'Supabase returns errors instead of throwing, so it can fail quietly if the code ignores them.'
        : 'Supabase returns errors instead of throwing, and access rules can match no rows, so it may change nothing.')
  } else if (node.kind === 'write') {
    const data = node.query?.fields ?? []
    const update = node.op?.startsWith('update')
    what = 'It ' + (writeVerbs[node.op ?? '']?.[1] ?? 'changes the') + ' ' + writeObject(node) + matching(node)
    const required = data.filter(field => !field.optional), optional = data.filter(field => field.optional)
    if (required.length) what += (update ? ' and changes ' : ' with ') + changes(required)
    if (optional.length) what += '. It may also ' + (update ? 'change ' : 'set ') + changes(optional)
    if (node.query?.createFields?.length) what += '. When inserting it sets ' + changes(node.query.createFields)
    if (node.query?.updateFields?.length) what += '. When updating it sets ' + changes(node.query.updateFields)
    what += literalFilters(node)
    const write = feature.writes.find(write => write.model === node.model && write.op === node.op)
    rules = write?.conditional ? 'This kind of change happens on some successful paths.' :
      write ? 'This kind of change happens on every successful path.' : ''
  } else if (node.kind === 'read') {
    const relations = feature.nodes.filter(item => item.relatedTo === node.id)
    what = 'It ' + (node.op === 'count' ? 'counts' : node.op === 'groupBy' ? 'groups' : node.op === 'aggregate' ? 'calculates statistics for' : 'reads') +
      ' ' + (node.model ?? 'database') + rows(node) + matching(node) + literalFilters(node)
    if (relations.length) what += '. The query also uses ' + list(relations.map(item => item.model + ' rows for ' +
      ({ include: 'loading related data', select: 'selecting related data', where: 'filtering', orderBy: 'sorting' }[item.op ?? ''] ?? 'related data')))
    if (node.attempt) rules = 'Access rules can hide rows, and Supabase returns errors instead of throwing.'
    if (node.op?.endsWith('OrThrow')) rules = 'The query throws if it finds no matching row.'
  } else if (node.kind === 'transaction') {
    what = 'The database commits the changes in this transaction together. An error can roll them back.'
  } else if (node.kind === 'external' && node.call?.module === 'supabase') {
    const { name, literal } = node.call
    if (name === 'never sent') {
      what = 'This builds a query that is never sent. Supabase sends a query only when it is awaited.'
      rules = 'No data changes here. Add await if it was meant to run.'
    } else if (name === 'rpc') {
      what = 'The app asks the database to run its function ' + literal
      rules = 'What it may read or write comes from its body in your SQL files.'
    } else {
      what = name === 'auth.signInWithOAuth' ? 'The app gets a sign-in link from Supabase Auth' : 'The app asks Supabase Auth: ' + name.slice(5)
    }
  } else if (node.kind === 'external') {
    const call = node.call
    what = call?.module === 'next/cache' && call.name === 'revalidatePath'
      ? 'The app asks Next.js to revalidate cached data for ' + (call.literal ?? 'the path supplied in code') :
      call?.module === 'cookies' && call.name === 'set'
        ? 'The app adds or replaces ' + (call.literal ? 'the ' + call.literal + ' cookie' : 'a cookie') + ' in the response' :
        (call?.module === 'bcryptjs' || call?.module === 'bcrypt') && /^hash(?:Sync)?$/.test(call.name)
          ? 'The app uses ' + call.module + ' to turn the supplied value into a hash' : node.call?.module === 'Response' && node.call.name === 'json' ? 'The app sends the result as JSON in the HTTP response.' :
      node.call?.module === 'next-auth' && node.call.name === 'auth' ? 'The app asks NextAuth for the current session.' :
      'The app calls ' + (node.call?.name ?? node.text.split('(')[0]) + (node.call?.module ? ' through ' + node.call.module : '') +
      (node.call?.literal === undefined ? '' : ' with ' + quoted(node.call.literal) + ' as its first argument')
  } else {
    what = node.text
    rules = 'The scan could not resolve the effects at this location.'
  }
  return { title, what: sentence(what), rules, why: (node.comments ?? []).map(comment => comment.replace(/^\/\/\/?\s?|^\/\*\*?\s?|\s?\*\/$/g, '').trim()), concept: stepConcept(feature, node) }
}

const earlyStops = (feature: Feature) => feature.nodes.filter(node => node.kind === 'stop' && !['complete', 'return', 'Call may throw'].includes(node.text))

export function unknownSummary(count: number) {
  return count ? 'The scan reports ' + countOf(count, 'unknown effect') + ' and may be incomplete.' : 'The scan reports no unknown effects.'
}

export function outsideSummary(feature: Feature) {
  if (!feature.outside?.length) return ''
  const uses = [...new Set(feature.outside.map(item => item.reason.includes('fetch') ? 'fetch' : 'the file system'))]
  return 'It also uses ' + list(uses) + ", which Pabalu doesn't follow. Data could be read or changed there."
}

export const aiReadNotice = 'Your agent read this. Pabalu checked that the cited code exists, not that this is right.'

/** A feature only the user's agent read. Nothing here is phrased as something the scan found. */
function aiFeatureSummary(feature: Feature) {
  const writes = [...new Set(feature.writes.map(write => write.model))]
  return [aiReadNotice,
    feature.reads.length ? 'Your agent says it reads ' + list(feature.reads) + '.' : 'Your agent named no reads.',
    writes.length ? 'Your agent says it writes ' + list(writes) + '.' : 'Your agent named no writes.']
}

/** AI-read additions to a parser feature, counted apart from what the scan found. */
function aiAdditions(feature: Feature) {
  const steps = feature.nodes.filter(node => node.ai).length
  const filled = [...feature.unknowns, ...(feature.outside ?? [])].filter(item => item.fill).length
  return [
    ...(steps ? ['Your agent added ' + countOf(steps, 'step') + ' here, labelled AI-read.'] : []),
    ...(filled ? ['Your agent explained ' + countOf(filled, 'unknown effect') + '. The unknowns stay until Pabalu can read that code.'] : []),
  ]
}

export function featureSummary(feature: Feature) {
  if (feature.ai) return aiFeatureSummary(feature)
  return [...parserSummary(feature), ...aiAdditions(feature)]
}

/** One sentence per traced write, hedged where the write may not happen. */
export function writeSentences(feature: Feature) {
  return [...new Set(feature.writes.map(write => {
    const careful = hedged(write)
    if (careful) {
      const when = write.via ? '' : write.conditional ? 'sometimes ' : 'always '
      return 'It ' + when + careful + ' ' + write.model + (write.via ? causes[write.via] : '') + '.'
    }
    const verb = writeVerbs[write.op]?.[1] ?? 'changes'
    const action = verb.replace(/ (?:a|the|matching)$/, '')
    return 'It ' + (write.conditional ? 'sometimes ' : 'always ') + action + ' ' + write.model + '.'
  }))]
}

function parserSummary(feature: Feature) {
  const outside = outsideSummary(feature)
  const indirect = feature.mayRead?.length ? feature.mayRead : undefined
  const writes = writeSentences(feature)
  return [
    feature.reads.length ? 'It reads ' + list(feature.reads) + '.'
      : feature.unknowns.length ? 'The scan could not confirm which data it reads.' : indirect ? 'The scan found no direct reads.'
        : outside ? 'The scan found no reads through traced queries.' : 'The scan found no database reads.',
    ...(indirect ? ['Access rules or database code may also read ' + list(indirect) + '.'] : []),
    ...(writes.length ? writes : [feature.unknowns.length ? 'The scan could not confirm which data it writes.' : outside ? 'The scan found no writes through traced queries.' : 'The scan found no database writes.']),
    ...(!outside || feature.unknowns.length ? [unknownSummary(feature.unknowns.length)] : []),
    ...(outside ? [outside] : []),
  ]
}

export function featureStory(feature: Feature) {
  if (feature.ai) {
    const steps = feature.nodes.filter(node => node.kind !== 'entry').map(node => node.text)
    const when = feature.method && feature.route ? ' on ' + feature.method + ' ' + feature.route : ''
    return 'Your agent says this feature runs' + when + (steps.length ? ': ' + steps.join(', then ') : '') + '. Pabalu checked only that the cited code exists.'
  }
  const facts = flowFacts(feature)
  const guards = feature.nodes.flatMap((node, index) => {
    const guard = guardFor(feature, node, facts)
    return guard ? [{ node, guard, index }] : []
  })
  const start = feature.kind ? entryHeadline(feature) : feature.route ? 'This feature runs when the app receives ' + featureName(feature)
    : feature.triggers.length ? entryHeadline(feature) : 'The app can call ' + featureName(feature) + ', a server action'
  const helper = feature.nodes.flatMap(node => {
    if (node.kind !== 'read' && node.kind !== 'write' && (node.kind !== 'stop' || node.text === 'return')) return []
    const outer = framesFor(feature, node).find(frame => frame.boundary !== 'transaction')
    return outer && !outer.boundary ? [outer] : []
  })[0]
  const auth = feature.nodes.find(node => node.call?.module === 'next-auth' && node.call.name === 'auth')
  const queries = feature.nodes.filter(node => node.kind === 'read' && !node.relatedTo)
  const read = queries.length === 1 ? 'It ' + lower(queryTitle(feature, queries[0]).replace(/^Find\b/, 'Finds').replace(/^Look up\b/, 'Looks up')
    .replace(/^Count\b/, 'Counts').replace(/^Group\b/, 'Groups').replace(/^Calculate\b/, 'Calculates'))
    : feature.reads.length ? 'It reads ' + list(feature.reads) : ''
  const rule = ({ node, guard }: typeof guards[number], startWithIf = true) => {
    const phrase = branchCondition(node, guard.when) ?? 'the check `' + node.text + '` is ' + guard.when
    const literal = stopDetail(guard.stop)
    const stop = /^new (?:Error|TypeError|RangeError)\(/.test(guard.stop.text) && literal !== guard.stop.text && !(facts.outgoing.get(guard.stop.id)?.length)
      ? 'raises the error ' + quoted(literal.replace(/\.$/, ''))
      : lower(stopConsequence(feature, guard.stop)).replace(/\.$/, '')
    const consequences = (facts.outgoing.get(guard.stop.id) ?? []).filter(edge => edge.label === 'catch')
    const target = consequences.length === 1 ? facts.nodes.get(consequences[0].to) : undefined
    const careful = target?.kind === 'write' ? hedged(target) : undefined
    const consequence = careful ? stop + ', which ' + careful + ' ' + hedgedObject(target!) : target?.kind === 'write' ? stop + ', which ' + (writeVerbs[target.op ?? '']?.[1] ?? 'changes the') + ' ' + writeObject(target) : stop
    return startWithIf ? 'If ' + phrase + ', it ' + consequence : consequence + ' if ' + phrase
  }
  const written = feature.nodes.filter(node => node.kind === 'write')
  const writes = new Map<string, string[]>()
  for (const write of feature.writes) {
    const action = hedged(write) ?? (writeVerbs[write.op]?.[1] ?? 'changes').replace(/ (?:a|the|matching)$/, '')
    const verb = (!write.via && write.conditional ? 'sometimes ' : '') + action
    writes.set(verb, [...(writes.get(verb) ?? []), write.model])
  }
  const phrases = Array.from(writes, ([verb, models]) => verb + ' ' + list(models))
  // What the database may add gets its own sentence, unless it is all there is.
  const direct = phrases.filter(phrase => !phrase.startsWith('may '))
  const actions = direct.length ? direct : phrases
  const added = direct.length ? phrases.filter(phrase => phrase.startsWith('may ')) : []
  const singleWrite = written.length === 1 && feature.writes.length === 1 && !feature.writes[0].conditional
    ? explainStep(feature, written[0]).what.split(/\. It may also /)[0].replace(/^It |\.$/g, '') : undefined
  const txKeys = new Set(written.map(node => framesFor(feature, node).findLast(frame => frame.boundary === 'transaction')?.key))
  const transaction = txKeys.size === 1 && !txKeys.has(undefined)
  const redirect = earlyStops(feature).findLast(node => /^(?:permanentRedirect|redirect)\(/.test(node.text)
    && !guards.some(({ guard }) => guard.stop.id === node.id) && !facts.incoming.get(node.id)?.some(edge => edge.label === 'catch'))
  const json = feature.nodes.some(node => node.call?.module === 'Response' && node.call.name === 'json')
  const unknown = feature.unknowns.length ? unknownSummary(feature.unknowns.length) : ''
  const ending = redirect ? 'can ' + lower(stopHeadline(redirect)) : json ? 'sends a JSON response' : !feature.kind && feature.exits?.length ? 'can return to its caller' : ''
  const outside = outsideSummary(feature)
  const action = singleWrite ?? list(actions)
  const last = action ? (transaction ? 'In one transaction, it ' : 'It ') + action + (ending && (redirect || json) ? ' and ' + ending.replace(/^can /, 'can then ') : '')
    : ending && !unknown ? 'It ' + ending : ''
  const initial = helper ? 'It calls ' + humanName(helper.name) +
    (auth && framesFor(feature, auth).some(frame => frame.key === helper.key) ? ', which asks NextAuth for the current session' : '')
    : auth ? 'It asks NextAuth for the current session' : !read && !action ? externalStory(feature) : ''
  const readIndex = queries.length ? feature.nodes.indexOf(queries[0]) : Infinity
  const before = guards.find(guard => guard.index < readIndex), after = guards.find(guard => guard.index > readIndex)
  const helperIndex = helper ? feature.nodes.findIndex(node => framesFor(feature, node).some(frame => frame.key === helper.key)) : -1
  const readLine = read ? read + (after ? ' and ' + rule(after, false) : '') : ''
  const parts = (before && initial && helperIndex >= 0 && before.index < helperIndex
    ? [rule(before), initial + (readLine ? ' and ' + lower(readLine) : ''), last]
    : [before ? (initial ? initial + ' and ' + rule(before, false) : rule(before)) : initial, readLine, last]
  ).filter(Boolean)
  return [sentence(start), ...parts.slice(0, unknown ? 2 : 3).map(sentence), ...(added.length ? [sentence('The database ' + list(added))] : []), ...(feature.opens?.length ? [sentence('It can open ' + list(feature.opens.map(item => item.to)))] : []), ...(unknown ? [unknown] : []), ...(outside ? [outside] : [])].join(' ')
}

function externalStory(feature: Feature) {
  const node = feature.nodes.find(node => node.kind === 'external' && node.call && !plumbing(node) && node.call.module !== 'Response')
  if (!node) return ''
  const title = externalTitle(node)
  return /^(?:Call|Sign|Send)\b/.test(title) ? 'It ' + lower(title.replace(/^(Call|Sign|Send)\b/, '$1s')) : ''
}

export const scanCoverage = 'Pabalu traces server actions, route handlers, and supported backend work in page renders, shared layouts, and dynamic metadata.'

const stackNames = { nextjs: 'Next.js', prisma: 'Prisma', supabase: 'Supabase', pg: 'node-postgres', neon: 'Neon', drizzle: 'Drizzle', firestore: 'Firestore', mongodb: 'MongoDB', typeorm: 'TypeORM', sequelize: 'Sequelize', knex: 'Knex', kysely: 'Kysely', mysql: 'MySQL', sqlite: 'SQLite', laravel: 'Laravel', express: 'Express', fastify: 'Fastify', koa: 'Koa', trpc: 'tRPC', nestjs: 'Nest.js', 'react-native': 'React Native', expo: 'Expo', flutter: 'Flutter', swift: 'Swift' }

export const firestoreNote = 'Firestore has no schema. Pabalu lists the fields it saw in your code and index file.'
/** The warning shown when no model was found. It speaks of Firestore only when the project uses Firestore. */
export function schemaBanner(facts: Pick<ProjectFacts, 'models' | 'stack'>): string | undefined {
  if (facts.models.length) return
  return facts.stack?.some(item => item.id === 'firestore')
    ? 'No Firestore collections found. Pabalu lists collections from firestore.rules and from fixed collection() and doc() paths in your code.'
    : 'No database schema found. Pabalu reads Prisma schemas, SQL migrations for Supabase and PostgreSQL, and supported Laravel migrations.'
}

export const mongoNote = 'These MongoDB collections have no schema in your code. Pabalu lists the fields it saw.'

export const mobileCoverage = 'Pabalu traces what each screen loads, what each tap does and which screens they open.'

export function diagramSummary(facts: ProjectFacts, diagram: 'map' | 'database') {
  const reads = new Set(facts.features.flatMap(feature => feature.reads)).size
  const writes = new Set(facts.features.flatMap(feature => feature.writes.filter(write => write.op !== 'auth').map(write => write.model))).size
  const stops = facts.features.filter(feature => earlyStops(feature).length).length
  return [
    diagram === 'database' ? 'The schema contains ' + countOf(facts.models.length, 'model') + ', ' + countOf(facts.declaredRelations.length, 'declared relation') + ' and ' + countOf(facts.possibleRelations.length, 'possible link') + '.'
      : 'The app has ' + countOf(facts.pages.length, isMobile(facts) ? 'screen' : 'page') + ' and ' + countOf(facts.features.length, 'feature') + '.',
    ...(diagram === 'map' && facts.stack?.length
      ? ['Detected stack evidence for ' + list(facts.stack.map(item => stackNames[item.id])) + '.'] : []),
    facts.models.length ? 'The features read from ' + countOf(reads, 'table') + ' and write to ' + countOf(writes, 'table') + '.'
      : "No database schema was found, so Pabalu can't tell which tables the features use.",
    ...(diagram === 'database' && facts.models.some(model => model.store === 'firestore') ? [firestoreNote] : []),
    ...(diagram === 'database' && facts.models.some(model => model.noSchema) ? [mongoNote] : []),
    ...(facts.schemaFiles?.some(file => /^supabase\//i.test(file))
      ? ['Supabase tables follow your SQL files. Changes made only in the Supabase dashboard are not visible.'] : []),
    ...(facts.schemaFiles?.some(file => /^db\//i.test(file))
      ? ['PostgreSQL edges follow traceable client calls and numbered migrations. A write edge shows a statement that can run, and the transaction can still roll it back.'] : []),
    ...(facts.stack?.some(item => item.id === 'laravel')
      ? ['Laravel coverage includes supported controller routes and calls into migration-backed tables. Routes show the paths declared in source.'] : []),
    ...(!facts.stack?.some(item => item.id === 'laravel') || facts.stack.some(item => item.id === 'nextjs') ? [isMobile(facts) ? mobileCoverage : scanCoverage] : []),
    countOf(stops, 'feature') + (stops === 1 ? ' has' : ' have') + ' an explicit stop or error path.',
    unknownSummary(facts.features.reduce((count, feature) => count + feature.unknowns.length, 0)),
    ...(facts.features.some(feature => feature.outside?.length)
      ? ['Some features use fetch or the file system, which Pabalu does not follow.'] : []),
  ]
}
