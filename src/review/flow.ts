import type { Feature, FlowNode } from '../shared/index.js'

export function graphOf(feature: Feature) {
  const nodes = new Map(feature.nodes.map(n => [n.id,n]))
  const next = new Map<string,FlowNode[]>()
  for (const edge of feature.edges) {
    const node = nodes.get(edge.to)
    if (!node) continue
    const successors = next.get(edge.from) ?? []
    successors.push(node)
    next.set(edge.from,successors)
  }
  return { entry: feature.nodes.find(n => n.kind === 'entry'), next }
}

export function stepEvidence(feature: Feature, node: FlowNode) {
  return { file: node.file, line: node.line, feature: feature.id, node: node.id, model: node.model }
}
