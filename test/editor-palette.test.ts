import { expect, test } from 'vitest'
import type { Change } from '../src/changes/operations.js'
import { connectorOperation, editorView, freeName, paletteFor, shapeOperation, type BoxRef } from '../web/editor/palette.js'
import { planNodeId } from '../web/editor/nodes.js'
import { areaGraph } from '../web/graphs.js'
import { systemView } from '../src/shared/system.js'
import { systemFacts } from './system-fixtures.js'

const table = (name: string, planned = false): BoxRef => ({ id: 'model:' + name, kind: 'table', name, planned })
const page = (route: string): BoxRef => ({ id: 'page:app' + route + '/page.tsx', kind: 'page', name: route, route, file: 'app' + route + '/page.tsx', planned: false })

test('the editor view follows the workspace view and an open area', () => {
  expect(editorView('database', '')).toBe('database')
  expect(editorView('map', '/community')).toBe('area')
  expect(editorView('map', '')).toBeUndefined()
  expect(editorView('infrastructure', '')).toBe('infrastructure')
  expect(editorView('pipeline', '')).toBe('pipeline')
  expect(editorView('structure', '')).toBe('structure')
  expect(editorView('unknowns', '')).toBeUndefined()
})

test('each diagram offers exactly the shapes and connectors it can plan', () => {
  const names = (view: Parameters<typeof paletteFor>[0]) => paletteFor(view).map(item => item.id)
  expect(names('database')).toEqual(['table', 'field', 'note', 'relation'])
  expect(names('area')).toEqual(['page', 'table', 'outside-call', 'note', 'link'])
  expect(names('infrastructure')).toEqual(['service'])
  expect(names('pipeline')).toEqual(['script', 'ci-step'])
  expect(paletteFor('database').find(item => item.id === 'field')).toMatchObject({ kind: 'shape', onto: ['table'] })
  expect(paletteFor('area').find(item => item.id === 'link')).toMatchObject({ kind: 'connector' })
})

test('shapes become the right planned change, and bad input becomes nothing', () => {
  expect(shapeOperation('table', { name: 'Class' })).toEqual({ kind: 'add_table', table: 'Class' })
  expect(shapeOperation('table', { name: 'two words' })).toBeUndefined()
  expect(shapeOperation('field', { name: 'title', onto: table('Class') })).toEqual({ kind: 'add_field', table: 'Class', field: 'title', type: 'String', optional: false, list: false })
  expect(shapeOperation('field', { name: 'title' })).toBeUndefined()
  expect(shapeOperation('page', { name: 'classes' })).toBeUndefined()
  expect(shapeOperation('page', { name: '/classes' })).toEqual({ kind: 'add_page', route: '/classes' })
  expect(shapeOperation('outside-call', { name: 'stripe', onto: page('/classes') })).toEqual({ kind: 'add_outside_call', route: '/classes', service: 'stripe' })
  expect(shapeOperation('service', { name: 'stripe' })).toEqual({ kind: 'add_service', name: 'stripe' })
  expect(shapeOperation('script', { name: 'db:seed' })).toEqual({ kind: 'add_script', name: 'db:seed' })
  expect(shapeOperation('ci-step', { name: '', onto: { id: 'script:lint', kind: 'script', name: 'lint', planned: false } })).toEqual({ kind: 'add_ci_step', script: 'lint' })
  expect(shapeOperation('note', { name: 'x', text: 'Check it', onto: table('Class') })).toEqual({ kind: 'note', target: { kind: 'model', id: 'Class' }, text: 'Check it' })
  expect(shapeOperation('note', { name: 'x', text: 'Check it', onto: { ...table('Class2'), planned: true, changeId: '3abe0de7-38e9-4e1f-83cc-e12a93353b0a' } })).toEqual({ kind: 'note', target: { kind: 'plan', id: '3abe0de7-38e9-4e1f-83cc-e12a93353b0a' }, text: 'Check it' })
  expect(shapeOperation('note', { name: 'x', text: 'Check it', onto: page('/classes') })).toEqual({ kind: 'note', target: { kind: 'page', id: 'app/classes/page.tsx' }, text: 'Check it' })
})

test('connectors become the right planned change, and the wrong ends become nothing', () => {
  expect(connectorOperation('database', table('Class'), table('Booking'), { field: 'booking' })).toEqual({ kind: 'add_relation', table: 'Class', field: 'booking', to: 'Booking' })
  expect(connectorOperation('area', page('/classes'), table('Class'), { use: 'saves' })).toEqual({ kind: 'connect_page', route: '/classes', table: 'Class', use: 'saves' })
  expect(connectorOperation('area', table('Class'), page('/classes'), { use: 'saves' })).toBeUndefined()
  expect(connectorOperation('infrastructure', table('Class'), table('Booking'), {})).toBeUndefined()
})

test('a pasted name gets a free number', () => {
  expect(freeName('Class', new Set())).toBe('Class')
  expect(freeName('Class', new Set(['Class']))).toBe('Class2')
  expect(freeName('Class', new Set(['Class', 'Class2']))).toBe('Class3')
  expect(freeName('/classes', new Set(['/classes']))).toBe('/classes2')
})

const change = (id: string, operation: Change['operation']) => ({ id, operation, state: 'draft' } as unknown as Change)

test('planNodeId names the box each diagram draws for a planned change', () => {
  expect(planNodeId('database', change('a', { kind: 'add_table', table: 'Class' }))).toBe('plan:a')
  expect(planNodeId('database', change('b', { kind: 'add_field', table: 'Class', field: 'x', type: 'String', optional: false, list: false }))).toBe('plan:b')
  expect(planNodeId('area', change('c', { kind: 'add_page', route: '/classes' }))).toBe('plan-page:/classes')
  expect(planNodeId('area', change('d', { kind: 'add_table', table: 'Event' }))).toBe('model:Event')
  expect(planNodeId('area', change('e', { kind: 'add_outside_call', route: '/classes', service: 'stripe' }))).toBe('plan-call:e')
  expect(planNodeId('area', change('f', { kind: 'connect_page', route: '/classes', table: 'Class', use: 'shows' }))).toBeUndefined()
  expect(planNodeId('infrastructure', change('g', { kind: 'add_service', name: 'stripe' }))).toBe('plan-service:g')
  expect(planNodeId('pipeline', change('h', { kind: 'add_script', name: 'x' }))).toBe('plan-script:h')
  expect(planNodeId('pipeline', change('i', { kind: 'add_ci_step', script: 'x' }))).toBe('plan-ci:i')
  expect(planNodeId('infrastructure', change('j', { kind: 'add_script', name: 'x' }))).toBeUndefined()
})

test('the area view draws a planned table and a planned outside call as dashed boxes', () => {
  const view = systemView(systemFacts())
  const planned = [change('t1', { kind: 'add_table', table: 'Event2' }), change('o1', { kind: 'add_outside_call', route: '/community', service: 'stripe' }),
    change('c1', { kind: 'connect_page', route: '/community', table: 'Event2', use: 'saves' })]
  const graph = areaGraph(view, '/community', false, planned)
  expect(graph.nodes.find(node => node.id === 'model:Event2')?.data).toMatchObject({ planned: true, detail: 'Planned table' })
  expect(graph.nodes.filter(node => node.id === 'model:Event2')).toHaveLength(1)
  expect(graph.nodes.find(node => node.id === 'plan-call:o1')?.data).toMatchObject({ planned: true, title: 'stripe', detail: 'Planned outside call' })
  expect(graph.edges).toContainEqual(expect.objectContaining({ target: 'plan-call:o1', label: 'calls' }))
  expect(graph.edges).toContainEqual(expect.objectContaining({ target: 'model:Event2', label: 'saves' }))
})

test('steps: a step or note dropped on a step, and a line between steps', () => {
  const step = (id: string, extra: Partial<BoxRef> = {}): BoxRef => ({ id, kind: 'step', name: id, planned: false, feature: 'f1', ...extra })
  expect(editorView('feature', '')).toBe('feature')
  expect(paletteFor('feature').map(item => item.id)).toEqual(['step', 'note', 'link'])
  expect(shapeOperation('step', { name: 'Check the role', onto: step('n2') })).toEqual({ kind: 'add_step', feature: 'f1', after: 'n2', text: 'Check the role' })
  expect(shapeOperation('step', { name: 'Check the role' })).toBeUndefined()
  expect(shapeOperation('step', { name: '', onto: step('n2') })).toBeUndefined()
  expect(shapeOperation('step', { name: 'x', onto: step('plan:1', { planned: true }) })).toBeUndefined()
  expect(shapeOperation('note', { name: 'x', text: 'Why', onto: step('n2') })).toEqual({ kind: 'note', target: { kind: 'step', id: 'n2', feature: 'f1' }, text: 'Why' })
  expect(connectorOperation('feature', step('n2'), step('n5'), { previous: 'n3' })).toEqual({ kind: 'reconnect_step', feature: 'f1', from: 'n2', previous: 'n3', to: 'n5' })
  expect(connectorOperation('feature', step('n2'), step('n5'), {})).toBeUndefined()
  expect(connectorOperation('feature', step('n2'), step('n3'), { previous: 'n3' })).toBeUndefined()
})

test('page flow and structure: palettes, shared files and notes on an area', () => {
  const area: BoxRef = { id: '/community', kind: 'area', name: 'Community', planned: false }
  const page: BoxRef = { id: 'page:app/c/page.tsx', kind: 'page', name: '/community', route: '/community', file: 'app/c/page.tsx', planned: false }
  expect(editorView('map', '', true)).toBe('flow')
  expect(editorView('map', '/community')).toBe('area')
  expect(editorView('structure', '')).toBe('structure')
  expect(paletteFor('flow').map(item => item.id)).toEqual(['outside-call', 'table', 'note', 'link'])
  expect(paletteFor('structure').map(item => item.id)).toEqual(['shared-file', 'note'])
  expect(shapeOperation('shared-file', { name: 'src/lib/audit.ts', onto: area, route: '/community' })).toEqual({ kind: 'add_shared_file', route: '/community', file: 'src/lib/audit.ts' })
  expect(shapeOperation('shared-file', { name: 'src/lib/audit.ts', onto: area })).toBeUndefined()
  expect(shapeOperation('shared-file', { name: 'not a path', onto: area, route: '/community' })).toBeUndefined()
  expect(shapeOperation('note', { name: 'x', text: 'Why', onto: area })).toEqual({ kind: 'note', target: { kind: 'group', id: '/community' }, text: 'Why' })
  expect(shapeOperation('outside-call', { name: 'stripe', onto: page })).toEqual({ kind: 'add_outside_call', route: '/community', service: 'stripe' })
  expect(connectorOperation('flow', page, { id: 'model:Post', kind: 'table', name: 'Post', planned: false }, { use: 'saves' })).toEqual({ kind: 'connect_page', route: '/community', table: 'Post', use: 'saves' })
})
