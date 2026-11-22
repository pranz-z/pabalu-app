import type { Feature, FlowNode, ProjectFacts } from '../shared/index.js'
import type { Concept } from './glossary.js'

export function humanName(name: string) {
  const words = name.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase()
  return words ? words[0].toUpperCase() + words.slice(1) : 'Unnamed feature'
}

const actions = new Map(Object.entries({
  create: 'Create a row', createMany: 'Create rows', createManyAndReturn: 'Create rows and return them',
  update: 'Update a row', updateMany: 'Update matching rows', updateManyAndReturn: 'Update matching rows and return them',
  upsert: 'Create or update a row', delete: 'Delete a row', deleteMany: 'Delete matching rows',
  findUnique: 'Look up a row', findUniqueOrThrow: 'Look up a required row',
  findFirst: 'Find the first matching row', findFirstOrThrow: 'Find a required matching row',
  findMany: 'Find matching rows', aggregate: 'Calculate totals or other statistics', groupBy: 'Group rows and calculate results',
  count: 'Count rows', connect: 'Link rows', disconnect: 'Unlink rows', set: 'Replace links',
  connectOrCreate: 'Find or create a row and link it',
}))

function stopWhat(text: string) {
  if (/^(?:permanentRedirect|redirect)\(/.test(text)) return 'Send the browser to another location'
  if (text.startsWith('notFound(')) return 'Show a not-found response'
  if (text.startsWith('forbidden(')) return 'Deny access'
  if (text.startsWith('unauthorized(')) return 'Require authorization'
  if (text === 'return') return 'Return from this function'
  if (text === 'complete') return 'Finish this path'
  return 'Raise an error'
}

export function stopDetail(node: FlowNode) {
  return node.text.match(/^(?:(?:new\s+)?(?:Error|TypeError|RangeError)|(?:permanentRedirect|redirect))\(\s*(['"])([^'"\r\n]*)\1\s*\)$/)?.[2] ?? node.text
}

export function stepHeadline(feature: Feature, node: FlowNode): string {
  switch (node.kind) {
    case 'entry': return 'Start ' + humanName(feature.name).toLowerCase()
    case 'check': return 'Check a condition'
    case 'stop': return stopWhat(node.text)
    case 'read': case 'write': {
      const action = actions.get(node.op ?? '') ?? (node.kind === 'read' ? 'Read data' : 'Change data')
      return node.model ? action + ' in ' + node.model : action
    }
    case 'transaction': return 'Run changes together'
    case 'external': return 'Call code outside this project'
    case 'unknown': return 'Unknown effect'
  }
}

function stepConcept(feature: Feature, node: FlowNode): Concept {
  switch (node.kind) {
    case 'entry': return /(?:^|\/)route\.[^/]+$/.test(feature.file) ? 'HTTP route' : 'Server action'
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

function rulesFor(feature: Feature, node: FlowNode) {
  if (node.kind === 'check') {
    const rules = feature.edges.filter(edge => edge.from === node.id).map(edge => {
      const next = feature.nodes.find(step => step.id === edge.to)
      const label = edge.label === 'true' ? 'When the condition is true' : edge.label === 'false' ? 'When the condition is false'
        : edge.label ? 'On the ' + edge.label + ' path' : 'Next'
      const stop = next && followingStop(feature, next)
      const result = stop ?? next
      return result ? label + ', ' + stepHeadline(feature, result).toLowerCase() + (stop ? ' (' + stopDetail(stop) + ')' : '') + '.' : ''
    })
    return rules.join(' ').trim() || 'The next step depends on the condition.'
  }
  if (node.kind === 'stop') {
    const previous = precedingBranches(feature, node.id).flatMap(edge => {
      const check = feature.nodes.find(step => step.id === edge.from && step.kind === 'check')
      return check && edge.label ? [check.text + ' is ' + edge.label] : []
    })
    const caught = feature.edges.some(edge => edge.from === node.id && edge.label === 'catch')
    return (previous.length ? 'Reached when ' + previous.join(' or ') + '. ' : '') +
      (caught ? 'An error handler continues from this step. ' : '') +
      (node.text === 'return' || node.text === 'complete' ? '' : stopDetail(node))
  }
  if (node.kind === 'write') {
    const write = feature.writes.find(write => write.model === node.model && write.op === node.op)
    return write?.conditional ? 'This kind of change only happens on some paths.'
      : write ? 'This kind of change happens on every successful path.' : ''
  }
  return node.kind === 'unknown' ? node.text : ''
}

export function explainStep(feature: Feature, node: FlowNode) {
  return { what: stepHeadline(feature, node), rules: rulesFor(feature, node), why: (node.comments ?? []).map(comment => comment.replace(/^\/\/\/?\s?|^\/\*\*?\s?|\s?\*\/$/g, '').trim()), concept: stepConcept(feature, node) }
}

const list = (items: string[]) => new Intl.ListFormat('en', { style: 'long', type: 'conjunction' }).format([...new Set(items)])
const triggerNames = { action: 'form submission', formAction: 'form button', event: 'event handler', call: 'function call', fetch: 'HTTP request' }
const earlyStops = (feature: Feature) => feature.nodes.filter(node => node.kind === 'stop' && node.text !== 'complete' && node.text !== 'return')

export function featureSummary(feature: Feature) {
  const stops = earlyStops(feature)
  return [
    feature.triggers.length ? 'Starts from ' + list(feature.triggers.map(trigger => triggerNames[trigger.kind])) + '.'
      : /(?:^|\/)route\.[^/]+$/.test(feature.file) ? 'Handles an HTTP request.' : 'No trigger was found in the scanned files.',
    feature.reads.length ? 'Reads ' + list(feature.reads) + '.' : 'No database reads were found.',
    feature.writes.length ? list(feature.writes.map(write => (write.conditional ? 'sometimes ' : '') + (actions.get(write.op) ?? 'change data').toLowerCase() + ' in ' + write.model))
      .replace(/^./, char => char.toUpperCase()) + '.' : 'No database writes were found.',
    stops.length ? 'This flow can ' + list(stops.map(node => stopWhat(node.text).toLowerCase() +
      (feature.edges.some(edge => edge.from === node.id && edge.label === 'catch') ? ' and continue in an error handler' : ''))) + '.'
      : 'No explicit early stops were found.',
    unknownSummary(feature.unknowns.length),
  ]
}

export function unknownSummary(count: number) {
  return count ? count + (count === 1 ? ' unknown effect. ' : ' unknown effects. ') + 'The scan may be incomplete.' : 'No unknown effects were reported.'
}

export function diagramSummary(facts: ProjectFacts, diagram: 'map' | 'database') {
  const reads = list(facts.features.flatMap(feature => feature.reads))
  const writes = list(facts.features.flatMap(feature => feature.writes.map(write => write.model)))
  const stops = facts.features.filter(feature => earlyStops(feature).length).length
  return [
    diagram === 'database' ? facts.models.length + ' schema models, ' + facts.declaredRelations.length + ' declared relations and ' + facts.possibleRelations.length + ' possible links.'
      : facts.pages.length + ' pages and ' + facts.features.length + ' features discovered. Pages can start features through forms, event handlers and HTTP requests.',
    'Reads ' + (reads || 'were not found') + '. Writes ' + (writes || 'were not found') + '.',
    stops ? stops + ' features have an early stop or error path.' : 'No explicit early stops were found.',
    unknownSummary(facts.features.reduce((count, feature) => count + feature.unknowns.length, 0)),
  ]
}

function followingStop(feature: Feature, start: FlowNode): FlowNode | undefined {
  let current = start
  const seen = new Set<string>()
  while (!seen.has(current.id)) {
    if (current.kind === 'stop') return current
    if (current.kind === 'check' || current.kind === 'unknown') return
    seen.add(current.id)
    const outgoing = feature.edges.filter(edge => edge.from === current.id)
    if (outgoing.length !== 1 || outgoing[0].label) return
    const next = outgoing[0].to
    if (feature.edges.filter(edge => edge.to === next).length !== 1) return
    const node = feature.nodes.find(node => node.id === next)
    if (!node) return
    current = node
  }
}

function precedingBranches(feature: Feature, start: string) {
  const seen = new Set<string>()
  let id = start
  while (!seen.has(id)) {
    seen.add(id)
    const incoming = feature.edges.filter(edge => edge.to === id)
    if (incoming.some(edge => edge.label) || incoming.length !== 1) return incoming
    const prior = incoming[0].from
    if (feature.edges.filter(edge => edge.from === prior).length !== 1) return incoming
    id = prior
  }
  return []
}
