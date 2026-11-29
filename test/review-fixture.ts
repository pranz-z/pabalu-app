import type { Feature, FlowNode, ProjectFacts } from '../src/shared/index.js'

export function node(kind: FlowNode['kind'], line: number, more: Partial<FlowNode> = {}): FlowNode {
  return { id: String(line), kind, file: 'app/actions.ts', line, text: kind, ...more }
}

export function feature(nodes: FlowNode[], links?: [number, number][], more: Partial<Feature> = {}): Feature {
  const edges = links?.map(([from,to]) => ({ from: String(from), to: String(to) })) ??
    nodes.slice(1).map((n,i) => ({ from: nodes[i].id, to: n.id }))
  return { id: 'app/actions.ts#save', name: 'save', file: 'app/actions.ts', line: 1, triggers: [{file:'app/page.tsx',line:2,kind:'action'}],
    reads: [], writes: [], unknowns: [], nodes, edges, ...more }
}

export function facts(...features: Feature[]): ProjectFacts {
  return { features, models: [], declaredRelations: [], possibleRelations: [], diagnostics: [], pages: [], symbolHashes: {} }
}
