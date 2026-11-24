import { expect, test } from 'vitest'
import type { Feature, FlowNode, ProjectFacts } from '../src/shared/index.js'
import { areaGraph, databaseGraph, flowGraph, pageFlowGraph, structureGraph, systemGraph } from '../web/graphs.js'
import { structureView } from '../src/explain/structure.js'
import { pageFlow } from '../src/explain/pageflow.js'
import { systemView } from '../src/shared/system.js'
import type { Change } from '../src/changes/operations.js'
import { facts, feature as fixtureFeature, gymPage, gymTable, node, page, systemFacts, table, write } from './system-fixtures.js'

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

const flowFor = (input: ProjectFacts, route: string) => pageFlow(input, input.pages.find(item => item.route === route)!.file)!
const planCall = (id: string, state: string, route: string, service: string) =>
  ({ id, state, operation: { kind: 'add_outside_call', route, service } } as unknown as Change)

test('the page flow draws the page, its tables and its outside calls', () => {
  const flow = flowFor(systemFacts(), '/checkout')
  const graph = pageFlowGraph(flow, false)
  const ids = graph.nodes.map(node => node.id)
  expect(ids).toEqual(expect.arrayContaining(['person', 'page:' + flow.page.file, 'model:Order', 'model:Payment', 'outside:' + flow.outside[0].id]))
  expect(graph.nodes.find(node => node.id === 'page:' + flow.page.file)!.data.title).toBe('/checkout')
  expect(graph.edges).toContainEqual(expect.objectContaining({ source: 'page:' + flow.page.file, target: 'outside:' + flow.outside[0].id, label: 'calls' }))
})

test('reads and saves of one table are separate, offset arrows', () => {
  const flow = flowFor(systemFacts(), '/checkout')
  const key = 'page:' + flow.page.file
  const read = pageFlowGraph(flow, false).edges.find(edge => edge.source === 'model:Order' && edge.target === key)!
  const saves = pageFlowGraph(flow, false).edges.find(edge => edge.source === key && edge.target === 'model:Order')!
  expect(read.label).toContain('read when')
  expect(saves.label).toContain('saves')
  expect(read.data!.points[0].x).not.toBe(saves.data!.points[1].x)
})

test('page flow may arrows are dashed and labelled', () => {
  const input = facts({
    models: [table('Lock')], features: [fixtureFeature('f', { writes: [write('Lock', { via: 'cascade' })] })], pages: [page('/p', ['f'])],
  })
  const edge = pageFlowGraph(flowFor(input, '/p'), false).edges.find(item => item.target === 'model:Lock')!
  expect(edge.label).toBe('may save')
  expect(edge.style?.strokeDasharray).toBeTruthy()
})

test('a planned outside call is a dashed box with a calls arrow, once, until it is built', () => {
  const flow = flowFor(systemFacts(), '/checkout')
  const planned = pageFlowGraph(flow, false, [planCall('c1', 'ready', '/checkout', 'stripe'), planCall('c2', 'ready', '/events', 'other')])
  expect(planned.nodes.find(node => node.id === 'plan-call:c1')?.data).toMatchObject({ planned: true, title: 'stripe', detail: 'Planned outside call' })
  expect(planned.nodes.some(node => node.id === 'plan-call:c2')).toBe(false)
  expect(planned.edges).toContainEqual(expect.objectContaining({ target: 'plan-call:c1', label: 'calls' }))
  expect(pageFlowGraph(flow, false, [planCall('c3', 'matches_code', '/checkout', 'stripe')]).nodes.some(node => node.id === 'plan-call:c3')).toBe(false)
})

test('a page with no features is just the page', () => {
  const graph = pageFlowGraph(flowFor(facts({ pages: [page('/empty')] }), '/empty'), false)
  expect(graph.nodes.map(node => node.id)).toEqual(['person', 'page:app/empty/page.tsx'])
  expect(graph.edges).toEqual([])
})

const planFile = (id: string, state: string, route: string, file: string) =>
  ({ id, state, operation: { kind: 'add_shared_file', route, file } } as unknown as Change)

test('the structure draws areas, shared files and data groups in three layers', () => {
  const view = structureView(systemFacts())
  const graph = structureGraph(view, '', false)
  const row = (prefix: string) => graph.nodes.filter(node => node.id.startsWith(prefix)).map(node => node.position.y)
  expect(graph.nodes.map(node => node.id)).toEqual(expect.arrayContaining(['/community', '/checkout', 'file:lib/billing.ts', 'file:lib/community.ts']))
  expect(Math.max(...view.areas.map(area => graph.nodes.find(node => node.id === area.id)!.position.y))).toBeLessThan(Math.min(...row('file:')))
  expect(Math.max(...row('file:'))).toBeLessThan(Math.min(...row('group:')))
})

test('focusing an area in the structure fades the arrows of the others', () => {
  const graph = structureGraph(structureView(systemFacts()), '/checkout', false)
  const opacity = (edge: { style?: { opacity?: unknown } }) => Number(edge.style?.opacity ?? 1)
  const mine = graph.edges.filter(edge => edge.source === '/checkout')
  expect(mine.length).toBeGreaterThan(0)
  expect(mine.every(edge => opacity(edge) === 1)).toBe(true)
  expect(graph.edges.filter(edge => edge.source === '/community').every(edge => opacity(edge) < 0.3)).toBe(true)
})

test('a file with may effects is dashed and labelled when its area is focused, and flags unknown steps', () => {
  const graph = structureGraph(structureView(systemFacts()), '/community', false)
  const edge = graph.edges.find(item => item.source === 'file:lib/community.ts' && item.target.startsWith('group:'))!
  expect(edge.label).toBe('may save')
  expect(edge.style?.strokeDasharray).toBeTruthy()
  expect(graph.nodes.find(node => node.id === 'file:lib/community.ts')!.data.hasUnknown).toBe(true)
  expect(graph.nodes.find(node => node.id === 'file:lib/billing.ts')!.data.hasUnknown).toBeFalsy()
})

test('many shared files show as folders, and an open folder shows its files', () => {
  const paths = Array.from({ length: 14 }, (_, index) => ['lib/a', 'lib/b', 'lib/c'][index % 3] + '/f' + index + '.ts')
  const input = facts({
    features: [fixtureFeature('f', { file: 'app/a/actions.ts', nodes: paths.map((path, index) => node('n' + index, path, 'external')) })],
    pages: [page('/a', ['f'])],
  })
  const view = structureView(input)
  const closed = structureGraph(view, '', false)
  expect(closed.nodes.filter(item => item.id.startsWith('folder:')).map(item => item.id)).toEqual(['folder:lib/a', 'folder:lib/b', 'folder:lib/c'])
  expect(closed.nodes.some(item => item.id.startsWith('file:'))).toBe(false)
  const open = structureGraph(view, '', false, 'lib/a')
  expect(open.nodes.filter(item => item.id.startsWith('file:')).length).toBe(view.folders.find(folder => folder.folder === 'lib/a')!.files.length)
})

test('a planned shared file is a dashed box with a goes-through arrow, until it is built', () => {
  const view = structureView(systemFacts())
  const planned = structureGraph(view, '', false, '', [planFile('p1', 'ready', '/checkout', 'lib/emails.ts'), planFile('p2', 'matches_code', '/checkout', 'lib/done.ts')])
  expect(planned.nodes.find(item => item.id === 'plan-file:p1')?.data).toMatchObject({ planned: true, title: 'emails.ts' })
  expect(planned.edges).toContainEqual(expect.objectContaining({ source: '/checkout', target: 'plan-file:p1', label: 'goes through' }))
  expect(planned.nodes.some(item => item.id === 'plan-file:p2')).toBe(false)
  const existing = structureGraph(view, '', false, '', [planFile('p3', 'ready', '/checkout', 'lib/billing.ts')])
  expect(existing.nodes.some(item => item.id === 'plan-file:p3')).toBe(false)
  expect(existing.edges).toContainEqual(expect.objectContaining({ target: 'file:lib/billing.ts', label: 'goes through' }))
})
