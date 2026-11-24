import { expect, test } from 'vitest'
import type { Feature, FlowNode, ProjectFacts } from '../src/shared/index.js'
import { areaGraph, databaseGraph, flowGraph, systemGraph } from '../web/graphs.js'
import { systemView } from '../src/shared/system.js'
import type { Change } from '../src/changes/operations.js'
import { gymPage, gymTable, systemFacts } from './system-fixtures.js'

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

test('keeps a 25-model ERD disjoint', () => {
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
  const { nodes } = databaseGraph(facts, false)
  expect(nodes).toHaveLength(25)
  for (const [index, a] of nodes.entries()) for (const b of nodes.slice(index + 1)) {
    const overlaps = a.position.x < b.position.x + b.width! && b.position.x < a.position.x + a.width! &&
      a.position.y < b.position.y + b.height! && b.position.y < a.position.y + a.height!
    expect(overlaps, a.id + ' / ' + b.id).toBe(false)
  }
})

test('the system overview stays small and every area with unknown effects says so', () => {
  const view = systemView(systemFacts())
  const graph = systemGraph(view, '', false)
  expect(graph.nodes.length).toBeLessThanOrEqual(16)
  const area = graph.nodes.find(node => node.id === '/community')!
  expect(area.data.detail).toContain('1 unknown effect')
  expect(area.data.hasUnknown).toBe(true)
  expect(graph.nodes.find(node => node.id === '/checkout')!.data.hasUnknown).toBeFalsy()
})

test('focusing an area fades the arrows of the others', () => {
  const view = systemView(systemFacts())
  const graph = systemGraph(view, '/community', false)
  const opacity = (edge: { style?: { opacity?: unknown } }) => Number(edge.style?.opacity ?? 1)
  const touching = graph.edges.filter(edge => edge.source === '/community' || edge.target === '/community')
  const others = graph.edges.filter(edge => edge.source !== '/community' && edge.target !== '/community')
  expect(touching.length).toBeGreaterThan(0)
  expect(touching.every(edge => opacity(edge) === 1)).toBe(true)
  expect(others.every(edge => opacity(edge) < 0.3)).toBe(true)
})

test('a may-save arrow is labelled, and dashed when nothing is certain', () => {
  const view = systemView(systemFacts())
  const lockGroup = view.groups.find(group => group.tables.includes('Lock'))!
  const edge = systemGraph(view, '/community', false).edges.find(item => item.source === '/community' && item.target === 'group:' + lockGroup.id)!
  expect(edge.label).toContain('may save')
  const only = systemView({ ...systemFacts(), features: [{ ...feature('x'), id: 'x', writes: [{ model: 'Lock', op: 'create', conditional: false, via: 'cascade' as const }] }],
    pages: [gymPage('/only', ['x'])], models: [gymTable('Lock')], declaredRelations: [] })
  const dashed = systemGraph(only, '/only', false).edges.find(item => item.target === 'group:Lock')!
  expect(dashed.label).toBe('may save')
  expect(dashed.style?.strokeDasharray).toBeTruthy()
})

test('an area shows every page and table it touches, and planned pages with their links', () => {
  const view = systemView(systemFacts())
  const graph = areaGraph(view, '/community', false)
  expect(graph.nodes.filter(node => node.id.startsWith('page:')).map(node => node.data.title).sort()).toEqual(['/community', '/community/post'])
  expect(graph.nodes.filter(node => node.id.startsWith('model:')).map(node => node.id).sort()).toEqual(['model:Lock', 'model:Post', 'model:Reply', 'model:User'])
  expect(graph.nodes.find(node => node.id === 'page:app/community/page.tsx')!.data.hasUnknown).toBe(true)
  const plan = (operation: Change['operation'], id: string) => ({ id, operation, state: 'ready' } as unknown as Change)
  const planned = areaGraph(view, '/community', false, [
    plan({ kind: 'add_page', route: '/community/classes' }, 'a'),
    plan({ kind: 'connect_page', route: '/community/classes', table: 'Report', use: 'saves' }, 'b'),
  ])
  expect(planned.nodes.find(node => node.id === 'plan-page:/community/classes')?.data).toMatchObject({ planned: true, detail: 'Planned page' })
  expect(planned.edges).toContainEqual(expect.objectContaining({ source: 'plan-page:/community/classes', target: 'model:Report', label: 'saves' }))
  expect(areaGraph(view, '/events', false, [plan({ kind: 'add_page', route: '/community/classes' }, 'a')]).nodes.some(node => node.id.startsWith('plan-page:'))).toBe(false)
})
