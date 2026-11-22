import { framesFor, type Feature, type FlowEdge, type FlowNode, type Location } from '../shared/index.js'
import { branchCondition, explainStep, flowFacts, guardFor, humanName, list, plumbing, stepHeadline, stopConsequence, type Guard } from './index.js'

export type TeachingStep = {
  id: string
  ids: string[]
  title: string
  site: Location
  kind: FlowNode['kind'] | 'helper' | 'finish'
  detail?: string
  guard?: Guard
  helper?: string
  details?: string[]
  hasUnknown?: boolean
}

export function mainSteps(feature: Feature, expanded = new Set<string>()) {
  return teachingFlow(feature, true, expanded).steps
}

const finishId = 'finish'

export function teachingFlow(feature: Feature, main: boolean, expanded: Set<string>) {
  const facts = flowFacts(feature)
  const owners = new Map<string, string>()
  const byId = new Map<string, TeachingStep>()
  const add = (step: TeachingStep) => { byId.set(step.id, step); return step }
  const attach = (node: FlowNode, step: TeachingStep) => { owners.set(node.id, step.id); step.ids.push(node.id) }
  const sensitive = (node: FlowNode) => node.kind === 'write' || node.kind === 'unknown'
  const helperFrame = (node: FlowNode) => framesFor(feature, node).find(frame => frame.boundary !== 'transaction')
  const helperSteps = new Map<string, TeachingStep>()
  const helperMembers = new Map<string, FlowNode[]>()
  const blockedHelpers = new Set<string>()
  const firstEffects = new Map<string, string>()
  const collapsed = new Map<string, string>()
  const hidden = new Set<string>()
  const exitSources = new Set(feature.exits ?? [])
  if (main) for (const node of feature.nodes) {
    const frame = helperFrame(node)
    if (!frame) continue
    const members = helperMembers.get(frame.key) ?? []
    members.push(node)
    helperMembers.set(frame.key, members)
  }

  for (const node of feature.nodes) {
    if (owners.has(node.id)) continue
    const frame = main ? helperFrame(node) : undefined
    const members = frame && helperMembers.get(frame.key)
    if (frame && members && !expanded.has(frame.key)) {
      const hasStory = frame.boundary === 'auth' || members.some(item => item.kind !== 'check' && !plumbing(item)
        && !(item.kind === 'stop' && (item.text === 'return' || item.text === 'complete' || item.call?.plumbing)))
      if (hasStory && !helperSteps.has(frame.key)) {
        const title = frame.boundary === 'auth' ? 'Run NextAuth ' + frame.name + ' callbacks' : humanName(frame.name)
        const id = sensitive(node) ? 'helper:' + node.id : node.id
        helperSteps.set(frame.key, add({ id, ids: [], title, site: frame, kind: 'helper', helper: frame.key }))
        if (sensitive(node)) firstEffects.set(node.id, id)
      }
      const step = helperSteps.get(frame.key)
      if (!hasStory && !step && !(node.kind === 'stop' && node.text === 'Call may throw')) {
        hidden.add(node.id)
        continue
      }
      if (step) {
        collapsed.set(node.id, step.id)
        if (sensitive(node)) blockedHelpers.add(frame.key)
        else {
          if (!blockedHelpers.has(frame.key)) attach(node, step)
          else hidden.add(node.id)
          continue
        }
      }
    }
    const guard = main ? guardFor(feature, node, facts) : undefined
    if (main && node.relatedTo && !expanded.has(node.id)) {
      const parent = byId.get(owners.get(node.relatedTo) ?? '')
      if (parent) { attach(node, parent); continue }
    }
    if (main && (plumbing(node) || (node.kind === 'check' && !guard && isPlumbingCheck(node, facts, exitSources))
      || (node.kind === 'external' && !node.call && isLegacyPlumbing(node)))) {
      hidden.add(node.id)
      continue
    }
    const title = stepHeadline(feature, node, facts)
    const detail = node.kind === 'unknown' ? node.text
      : guard ? branchCondition(node, guard.when) ? stopConsequence(feature, guard.stop)
        : node.text + ' is ' + guard.when + '\n' + stopConsequence(feature, guard.stop)
        : node.kind === 'check' && !node.condition?.yes ? node.text : undefined
    const step = add({ id: node.id, ids: [], title, kind: node.kind, site: node, detail, guard })
    if (main && node.call?.boundaryKey && !expanded.has(node.call.boundaryKey) && helperMembers.has(node.call.boundaryKey)) {
      step.kind = 'helper'
      step.helper = node.call.boundaryKey
      helperSteps.set(node.call.boundaryKey, step)
    }
    attach(node, step)
    if (main && node.kind === 'external' && !node.call && !expanded.has(node.id)) {
      let current = node
      while (true) {
        const next = facts.outgoing.get(current.id) ?? []
        if (next.length !== 1 || next[0].label) break
        const candidate = facts.nodes.get(next[0].to)
        if (candidate?.kind !== 'external' || candidate.call || candidate.frameIds?.length || owners.has(candidate.id)
          || expanded.has(candidate.id) || (facts.incoming.get(candidate.id)?.length ?? 0) !== 1) break
        attach(candidate, step)
        current = candidate
      }
    }
    if (guard && !feature.nodes.some(item => item.id !== node.id && guard.path.includes(item.id) && owners.has(item.id))) {
      for (const id of guard.path) {
        const item = facts.nodes.get(id)!
        if (facts.incoming.get(id)?.some(edge => edge.from !== node.id && !guard.path.includes(edge.from))) continue
        attach(item, step)
      }
    }
  }

  for (const step of helperSteps.values()) {
    const contents = helperMembers.get(step.helper!) ?? []
    const reads = contents.filter(node => node.kind === 'read').map(node => node.model!)
    const queries = contents.filter(node => node.kind === 'read' && !node.relatedTo)
    const writes = contents.filter(node => node.kind === 'write').map(node => node.model!)
    const unknowns = contents.filter(node => node.kind === 'unknown')
    step.details = [...new Set([...step.ids, ...contents.map(node => node.id)])]
    step.hasUnknown = unknowns.length > 0
    const checks = contents.flatMap(node => {
      const guard = guardFor(feature, node, facts)
      const phrase = guard && branchCondition(node, guard.when)
      return guard ? ['If ' + (phrase ?? node.text + ' is ' + guard.when) + ', ' + stopConsequence(feature, guard.stop).replace(/^./, char => char.toLowerCase())] : []
    })
    const guardedStops = new Set(contents.flatMap(node => guardFor(feature, node, facts)?.stop.id ?? []))
    const otherStops = contents.filter(node => node.kind === 'stop' && !guardedStops.has(node.id)
      && (node.text !== 'complete' && (node.text !== 'return' || node.stopValue)) && !(node.text === 'Call may throw' && node.call?.plumbing))
      .map(node => stopConsequence(feature, node))
    const internals = contents.filter(node => node.kind === 'transaction' || (node.kind === 'external' && !plumbing(node)
      && (node.call?.module === 'next-auth' || node.call?.module === 'cookies' && ['set', 'delete'].includes(node.call.name))))
      .map(node => stepHeadline(feature, node, facts))
    step.detail = [
      ...(queries.length === 1 ? [stepHeadline(feature, queries[0], facts)] : reads.length ? ['Reads ' + list(reads)] : []),
      ...(writes.length ? ['Writes ' + list(writes)] : []),
      ...(unknowns.length ? [unknowns.length + (unknowns.length === 1 ? ' unknown effect' : ' unknown effects')] : []),
      ...new Set([...internals, ...checks, ...otherStops]),
    ].join('\n') || undefined
  }

  const complete = main && feature.exits?.length && feature.nodes.some(node => node.kind !== 'entry' && exitSources.has(node.id)
    && node.kind !== 'stop' && !(node.call?.module === 'Response' && node.call.name === 'json'))
  if (complete) add({ id: finishId, ids: [], kind: 'finish', title: feature.route ? 'Finish handling the request' : 'Return to the caller',
    site: feature.nodes.findLast(node => exitSources.has(node.id)) ?? feature })

  const resolve = (start: string, label?: string, within?: string) => {
    const targets: { to: string; label?: string }[] = []
    const visited = new Set<string>()
    const todo = [{ to: start, label }]
    while (todo.length) {
      const candidate = todo.pop()!
      const key = JSON.stringify(candidate)
      if (visited.has(key)) continue
      visited.add(key)
      const owner = owners.get(candidate.to)
      const entrance = firstEffects.get(candidate.to)
      if (owner && owner !== within) {
        const target = entrance && within !== entrance && collapsed.get(within ?? '') !== entrance ? entrance : owner
        if (collapsed.get(within ?? '') !== target) targets.push({ to: target, label: candidate.label })
        continue
      }
      if (complete && exitSources.has(candidate.to)) {
        const node = facts.nodes.get(candidate.to)!
        if (node.kind !== 'stop' && !(node.call?.module === 'Response' && node.call.name === 'json')) targets.push({ to: finishId, label: candidate.label })
      }
      if (!owner || owner === within) for (const edge of (facts.outgoing.get(candidate.to) ?? []).toReversed()) {
        const step = within && byId.get(within)
        const internal = step && step.kind === 'helper' && (collapsed.get(edge.to) === within || owners.get(edge.to) === within)
        todo.push({ to: edge.to, label: candidate.label ?? (hidden.has(candidate.to) || internal ? undefined : edge.label) })
      }
    }
    return targets
  }
  const edges: FlowEdge[] = []
  for (const [effect, helper] of firstEffects) edges.push({ from: helper, to: owners.get(effect)! })
  for (const step of byId.values()) {
    const targets = new Map<string, Set<string | undefined>>()
    const inner = new Set(step.ids)
    const starts = step.ids.filter(id => id === step.id || facts.incoming.get(id)?.some(edge => !inner.has(edge.from)))
    for (const id of starts) for (const target of resolve(id, undefined, step.id)) {
      if (!targets.has(target.to)) targets.set(target.to, new Set())
      targets.get(target.to)!.add(target.label)
    }
    for (const [to, labels] of targets) {
      if (labels.has('true') && labels.has('false')) { labels.delete('true'); labels.delete('false'); labels.add(undefined) }
      if (labels.has(undefined) && labels.has('catch')) labels.delete('catch')
      if (labels.size > 1 && labels.has(undefined)) labels.delete(undefined)
      for (const label of labels) edges.push({ from: step.id, to, ...(label && { label }) })
    }
  }
  return { steps: [...byId.values()], edges }
}

function isLegacyPlumbing(node: FlowNode) {
  return /^(?:String|Number|Boolean|Date|JSON\.[a-z]+)\(/.test(node.text)
}

function isPlumbingCheck(node: FlowNode, facts: ReturnType<typeof flowFacts>, exits: Set<string>) {
  if (!node.checkMode || node.checkMode === 'loop' || node.checkMode === 'switch' || exits.has(node.id)) return false
  const todo = (facts.outgoing.get(node.id) ?? []).map(edge => edge.to)
  const visible = new Set<string>()
  const visited = new Set([node.id])
  while (todo.length) {
    const id = todo.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    const next = facts.nodes.get(id)
    if (next?.kind === 'stop' && next.text === 'Call may throw' && next.call?.plumbing) continue
    if (next && !exits.has(next.id) && (plumbing(next) || (next.kind === 'check' && ['value', 'optional', 'nullish'].includes(next.checkMode ?? '')))) {
      todo.push(...(facts.outgoing.get(id) ?? []).map(edge => edge.to))
    } else visible.add(id)
  }
  return visible.size === 1
}

export function explainTeachingStep(feature: Feature, step: TeachingStep, node?: FlowNode) {
  if (step.kind === 'helper' && !node) return {
    title: step.title,
    what: step.title.endsWith('with NextAuth') ? explainStep(feature, feature.nodes.find(node => node.id === step.id)!).what
      : step.title === 'Retry on error' ? 'The loop can attempt the operation again when the error handler lets it continue.'
      : 'The feature calls ' + step.title + ', defined in ' + step.site.file + '.',
    rules: step.detail?.replaceAll('\n', '. ') ?? '',
    why: [...new Set((step.details ?? []).flatMap(id => {
      const item = feature.nodes.find(node => node.id === id)
      return item?.comments?.length ? explainStep(feature, item).why : []
    }))],
    concept: 'Control flow' as const,
  }
  if (node) return explainStep(feature, node)
  return {
    title: step.title,
    what: feature.route ? 'The request handler reaches an ordinary completion.' : 'Control returns to the code that called this server action.',
    rules: '',
    why: [],
    concept: 'Control flow' as const,
  }
}

export function preferredFeature(features: Feature[]) {
  const scored = features.map(feature => ({
    feature,
    count: mainSteps(feature).length,
    guarded: feature.nodes.some(node => guardFor(feature, node)),
    terminal: feature.nodes.some(node => {
      const guard = guardFor(feature, node)
      return guard && !feature.edges.some(edge => edge.from === guard.stop.id)
    }),
  }))
  return scored.filter(({ feature, guarded }) => !feature.unknowns.length && feature.writes.length && guarded)
    .sort((a, b) => Number(b.count <= 14) - Number(a.count <= 14) || Number(b.terminal) - Number(a.terminal) || a.count - b.count)[0]?.feature ??
    features.find(feature => !feature.unknowns.length && feature.writes.length) ??
    features.find(feature => !feature.unknowns.length) ?? features[0]
}

