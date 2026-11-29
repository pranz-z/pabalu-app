import type { AiCitation, AiEdge, AiFact, AiFactView, AiMark, AiNode } from './ai.js'
import type { Feature, FlowEdge, FlowNode, ProjectFacts } from './index.js'

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const site = (citations: AiCitation[]) => ({ file: citations[0].file, line: citations[0].line })

/**
 * A copy of the parser facts with drawable AI facts added, every added item marked with `ai`.
 * Only views use it. Plans, checks and decisions keep the parser facts, so an AI item can never match code.
 */
export function withAiFacts(facts: ProjectFacts, views: AiFactView[]): ProjectFacts {
  const merged = structuredClone(facts)
  const live = views.filter(view => view.state === 'checked' || view.state === 'outdated')
  if (!live.length) return merged
  const mark = (view: AiFactView): AiMark => ({ factId: view.fact.id, state: view.state as AiMark['state'] })
  const of = <K extends AiFact['kind']>(kind: K) => live.filter((view): view is AiFactView & { fact: Extract<AiFact, { kind: K }> } => view.fact.kind === kind)
  const model = (name: string) => merged.models.find(item => same(item.name, name) || (!!item.mappedName && same(item.mappedName, name)))
  const tableName = (name: string) => model(name)?.name ?? name

  for (const view of of('model')) {
    const { fact } = view
    merged.models.push({ name: fact.name, kind: 'model', ...site(fact.citations), ai: mark(view),
      fields: fact.fields.map(field => ({ name: field.name, type: field.type, optional: field.optional ?? false, list: field.list ?? false, ...site(field.citations), ai: mark(view) })) })
  }

  function addSteps(feature: Feature, view: AiFactView, nodes: AiNode[], edges: AiEdge[], effects: boolean) {
    const id = (key: string) => nodes.some(node => node.key === key) ? 'ai:' + view.fact.id + ':' + key : key
    for (const node of nodes) {
      const added: FlowNode = { id: id(node.key), kind: node.kind, text: node.text, ...site(node.citations), ai: mark(view),
        ...(node.model && { model: tableName(node.model) }), ...(node.op && { op: node.op }) }
      feature.nodes.push(added)
      if (!effects || !added.model) continue
      if (node.kind === 'read' && !feature.reads.includes(added.model)) feature.reads.push(added.model)
      if (node.kind === 'write') feature.writes.push({ model: added.model, op: node.op ?? 'write', conditional: false })
    }
    for (const edge of edges) feature.edges.push({ from: id(edge.from), to: id(edge.to), ...(edge.label && { label: edge.label }), ai: mark(view) } satisfies FlowEdge)
    return id
  }

  for (const view of of('feature')) {
    const { fact } = view
    const entry = 'ai:' + fact.id + ':entry'
    const feature: Feature = { id: 'ai:' + fact.id, name: fact.name, ...site(fact.citations), triggers: [], reads: [], writes: [],
      nodes: [{ id: entry, kind: 'entry', text: fact.name, ...site(fact.citations), ai: mark(view) }], edges: [], unknowns: [], ai: mark(view),
      ...(fact.route && { route: fact.route }), ...(fact.method && { method: fact.method }) }
    const id = addSteps(feature, view, fact.nodes, fact.edges, true)
    // A step nothing leads to starts from the entry, so the flow reads from the top.
    const targets = new Set(fact.edges.map(edge => id(edge.to)))
    for (const node of fact.nodes) if (!targets.has(id(node.key))) feature.edges.push({ from: entry, to: id(node.key), ai: mark(view) })
    merged.features.push(feature)
  }

  for (const view of of('node')) {
    const feature = merged.features.find(item => item.id === view.fact.feature)
    if (feature) addSteps(feature, view, view.fact.nodes, view.fact.edges, !!feature.ai)
  }

  for (const view of of('fill')) {
    const { fact } = view
    for (const feature of merged.features) {
      const target = [...feature.unknowns, ...(feature.outside ?? [])].find(item =>
        item.file === fact.unknown.file && item.line === fact.unknown.line && item.reason === fact.unknown.reason)
      if (!target) continue
      target.fill = { ...mark(view), text: fact.text }
      const nodes = fact.nodes ?? []
      const id = addSteps(feature, view, nodes, fact.edges ?? [], false)
      const marker = feature.nodes.find(node => node.kind === 'unknown' && node.file === target.file && node.line === target.line)
      if (marker && nodes.length && !fact.edges?.length) feature.edges.push({ from: marker.id, to: id(nodes[0].key), ai: mark(view) })
      break
    }
  }

  for (const view of of('field')) {
    const { fact } = view
    model(fact.model)?.fields.push({ name: fact.name, type: fact.type, optional: fact.optional ?? false, list: fact.list ?? false, ...site(fact.citations), ai: mark(view) })
  }
  for (const view of of('relation')) {
    const { fact } = view
    merged.possibleRelations.push({ from: tableName(fact.from), field: fact.field, to: tableName(fact.to), ...site(fact.citations), ai: mark(view) })
  }
  for (const view of of('page')) {
    merged.pages.push({ route: view.fact.route, featureIds: view.fact.features, ...site(view.fact.citations), ai: mark(view) })
  }
  return merged
}

/** AI-read steps, reads and writes in a feature, so summaries can count them apart from the parser's. */
export function aiCounts(feature: Feature): { nodes: number; reads: number; writes: number } {
  const ai = feature.nodes.filter(node => node.ai)
  if (feature.ai) return { nodes: ai.length, reads: feature.reads.length, writes: feature.writes.length }
  return { nodes: ai.length, reads: 0, writes: 0 }
}

/** What the app lists about AI-read facts that are not drawn, so none of them vanish quietly. */
export function aiFindings(views: AiFactView[], failures: { file: string; reason: string }[] = []) {
  return {
    broken: views.filter(view => view.state === 'broken').map(view => ({ id: view.fact.id, kind: view.fact.kind, reason: view.reason ?? 'the cited code is gone' })),
    outdated: views.filter(view => view.state === 'outdated').length,
    retired: views.filter(view => view.state === 'retired').length,
    failures,
  }
}
