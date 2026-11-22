import { expect, test } from 'vitest'
import type { Feature, FlowNode, ProjectFacts } from '../src/shared/index.js'
import { appGraph, databaseGraph, flowGraph, mapGroups, mapPageSize } from '../web/graphs.js'

const file = 'app/studio/actions.ts'
const location = { file, line: 1 }
const feature = (name: string): Feature => ({
  ...location, id: file + '#' + name, name, reads: [], writes: [], triggers: [], unknowns: [], nodes: [], edges: [],
})

test('folds a 70-step flow while keeping all writes, stops and unknowns at readable zoom', () => {
  const flow = feature('prepareOrders')
  const significant: Record<number, FlowNode['kind']> = { 0: 'entry', 14: 'write', 31: 'stop', 47: 'unknown', 69: 'write' }
  flow.nodes = Array.from({ length: 70 }, (_, index) => ({
    ...location, id: String(index), line: index + 1, text: 'step ' + index,
    kind: significant[index] ?? 'external',
  }))
  flow.edges = flow.nodes.slice(1).map((node, index) => ({ from: String(index), to: node.id }))
  const main = flowGraph(flow, true, false, new Set())
  expect(main.nodes.length).toBeLessThan(12)
  expect(flowGraph(flow, false, false, new Set()).nodes).toHaveLength(70)
  for (const id of Object.keys(significant)) {
    expect(main.nodes.find(node => node.id === id)?.data.selection).toEqual({ kind: 'step', ids: [id] })
  }
  expect(main.initial(620).zoom).toBe(1)
  expect(main.nodes[0].position.y).toBeLessThan(main.nodes.at(-1)!.position.y)
})

test('focuses and pages a 60-feature app map and keeps a 25-model ERD disjoint', () => {
  const features = Array.from({ length: 60 }, (_, index) => feature('reserveSeat' + index))
  const facts: ProjectFacts = {
    features, diagnostics: [], symbolHashes: {}, possibleRelations: [],
    pages: [{ ...location, route: '/studio/workshops', featureIds: features.map(item => item.id) }],
    models: Array.from({ length: 25 }, (_, index) => ({
      ...location, name: 'Workshop' + index, kind: 'model', fields: [],
    })),
    declaredRelations: Array.from({ length: 20 }, (_, index) => ({
      ...location, from: 'Workshop' + index, to: 'Workshop' + (index + 1), field: 'session',
    })),
  }
  const groups = mapGroups(facts)
  expect(appGraph(facts, groups, '', 0, false).nodes).toHaveLength(1)
  for (let index = 0; index < 5; index++) {
    const graph = appGraph(facts, groups, '/studio', index, false)
    const visible = graph.nodes.filter(node => node.data.selection.kind === 'feature')
    expect(visible.map(node => node.id)).toEqual(features.slice(index * mapPageSize, (index + 1) * mapPageSize).map(item => 'feature:' + item.id))
  }
  const { nodes } = databaseGraph(facts, false)
  expect(nodes).toHaveLength(25)
  for (const [index, a] of nodes.entries()) for (const b of nodes.slice(index + 1)) {
    const overlaps = a.position.x < b.position.x + b.width! && b.position.x < a.position.x + a.width! &&
      a.position.y < b.position.y + b.height! && b.position.y < a.position.y + a.height!
    expect(overlaps, a.id + ' / ' + b.id).toBe(false)
  }
})
