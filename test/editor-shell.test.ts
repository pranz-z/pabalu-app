import { expect, test } from 'vitest'
import type { Change } from '../src/changes/operations.js'
import type { DiagramNode } from '../web/graphs.js'
import { boxOfNode, buttonsFor, checkedAgainst, connectionMenu, renameOperation } from '../web/editor/ui.js'
import type { BoxRef } from '../web/editor/palette.js'

const change = (state: Change['state'], extra: Partial<Change> = {}) => ({ id: 'c1', state, ready: state !== 'draft' && state !== 'proposed' && state !== 'conflict', approved: false, operation: { kind: 'add_table', table: 'Class' }, ...extra }) as unknown as Change
const node = (id: string, selection: DiagramNode['data']['selection'], title = id, extra: Partial<DiagramNode['data']> = {}) => ({ id, data: { title, selection, ...extra } }) as unknown as DiagramNode

test('the properties actions follow the state of the change', () => {
  expect(buttonsFor(change('draft'))).toEqual(['Mark ready', 'Delete'])
  expect(buttonsFor(change('proposed'))).toEqual(['Mark ready', 'Delete'])
  expect(buttonsFor(change('ready'))).toEqual(['Back to draft', 'Approve', 'Mark done by hand', 'Delete'])
  expect(buttonsFor(change('pending'))).toEqual(['Back to draft', 'Approve', 'Mark done by hand', 'Delete'])
  expect(buttonsFor(change('ready', { approved: true }))).toEqual(['Mark done by hand', 'Delete'])
  expect(buttonsFor(change('needs_human_check'))).toEqual(['Back to draft', 'Approve', 'Mark done by hand', 'Delete'])
  expect(buttonsFor(change('matches_code'))).toEqual(['Back to draft', 'Approve', 'Mark done by hand', 'Delete'])
  expect(buttonsFor(change('done'))).toEqual(['Mark not done', 'Delete'])
  expect(buttonsFor(change('conflict'))).toEqual(['Delete'])
})

test('checked against code says matches, does not match or not yet', () => {
  expect(checkedAgainst(change('matches_code'))).toBe('matches')
  expect(checkedAgainst(change('done'))).toBe('matches')
  expect(checkedAgainst(change('done', { detail: 'Marked done by you. The code does not show it yet.' }))).toBe('does not match')
  for (const state of ['draft', 'ready', 'pending', 'needs_human_check', 'conflict'] as const) expect(checkedAgainst(change(state))).toBe('not yet')
})

const page: BoxRef = { id: 'page:a', kind: 'page', name: '/classes', route: '/classes', file: 'app/classes/page.tsx', planned: false }
const table: BoxRef = { id: 'model:Class', kind: 'table', name: 'Class', planned: false }

test('the connection menu offers shows, saves and both for a page and a table, a field for two tables, and nothing else', () => {
  expect(connectionMenu('area', page, table).map(choice => choice.label)).toEqual(['shows', 'saves', 'shows and saves'])
  expect(connectionMenu('area', table, page).map(choice => choice.label)).toEqual(['shows', 'saves', 'shows and saves'])
  expect(connectionMenu('database', table, { ...table, id: 'Booking', name: 'Booking' })).toEqual([{ label: 'Field name', ask: 'field' }])
  expect(connectionMenu('area', table, table)).toEqual([])
  expect(connectionMenu('infrastructure', table, page)).toEqual([])
})

test('a rename replaces the name an operation holds, and kinds without a name stay as they are', () => {
  expect(renameOperation({ kind: 'add_table', table: 'Class' }, 'Lesson')).toEqual({ kind: 'add_table', table: 'Lesson' })
  expect(renameOperation({ kind: 'add_page', route: '/a' }, '/b')).toEqual({ kind: 'add_page', route: '/b' })
  expect(renameOperation({ kind: 'add_service', name: 'a' }, 'b')).toEqual({ kind: 'add_service', name: 'b' })
  expect(renameOperation({ kind: 'add_script', name: 'a' }, 'b')).toEqual({ kind: 'add_script', name: 'b' })
  expect(renameOperation({ kind: 'add_outside_call', route: '/a', service: 'x' }, 'y')).toEqual({ kind: 'add_outside_call', route: '/a', service: 'y' })
  expect(renameOperation({ kind: 'connect_page', route: '/a', table: 'T', use: 'shows' }, 'x')).toBeUndefined()
  expect(renameOperation({ kind: 'add_table', table: 'Class' }, 'two words')).toBeUndefined()
})

test('a diagram node becomes a box the editor can plan from', () => {
  const planned = [change('draft', { id: 'p1', operation: { kind: 'add_table', table: 'Booking' } }), change('draft', { id: 'p2', operation: { kind: 'add_page', route: '/events' } })]
  expect(boxOfNode('database', node('Class', { kind: 'model', id: 'Class' }), [])).toEqual({ id: 'Class', kind: 'table', name: 'Class', planned: false })
  expect(boxOfNode('database', node('plan:p1', { kind: 'plan', id: 'p1' }), planned)).toEqual({ id: 'plan:p1', kind: 'table', name: 'Booking', planned: true, changeId: 'p1' })
  expect(boxOfNode('area', node('page:app/classes/page.tsx', { kind: 'page', id: 'app/classes/page.tsx' }, '/classes'), [])).toEqual({ id: 'page:app/classes/page.tsx', kind: 'page', name: '/classes', route: '/classes', file: 'app/classes/page.tsx', planned: false })
  expect(boxOfNode('area', node('plan-page:/events', { kind: 'plan', id: 'p2' }, '/events'), planned)).toMatchObject({ kind: 'page', route: '/events', planned: true, changeId: 'p2' })
  expect(boxOfNode('area', node('model:Class', { kind: 'model', id: 'Class' }), [])).toMatchObject({ kind: 'table', name: 'Class', planned: false })
  expect(boxOfNode('pipeline', node('script:lint', { kind: 'pipeline', id: 'script:lint' }, 'lint'), [])).toMatchObject({ kind: 'script', name: 'lint' })
  expect(boxOfNode('pipeline', node('job:x', { kind: 'pipeline', id: 'job:x' }, 'Verify'), [])).toBeUndefined()
})

test('steps: boxes for code steps and planned steps, and a planned step can be reworded', () => {
  const feature = { id: 'f1', nodes: [{ id: 'n1', kind: 'entry' }, { id: 'n2', kind: 'check' }] } as unknown as import('../src/shared/index.js').Feature
  const sel = { kind: 'step', ids: ['n2'] } as DiagramNode['data']['selection']
  expect(boxOfNode('feature', node('n1', sel, 'Start'), [], feature)).toMatchObject({ kind: 'step', entry: true, planned: false, feature: 'f1' })
  expect(boxOfNode('feature', node('n2', sel, 'Check'), [], feature)).toMatchObject({ kind: 'step', entry: false })
  const plan = change('draft', { id: 'c9', operation: { kind: 'add_step', feature: 'f1', after: 'n2', text: 'Log it' } as never })
  expect(boxOfNode('feature', node('plan:c9', sel), [plan], feature)).toMatchObject({ kind: 'step', name: 'Log it', planned: true, changeId: 'c9' })
  expect(renameOperation(plan.operation, 'Log it twice')).toEqual({ kind: 'add_step', feature: 'f1', after: 'n2', text: 'Log it twice' })
})

test('page flow and structure: boxes for the page, tables, planned calls, files and areas', () => {
  const page = { kind: 'page', id: 'app/c/page.tsx' } as DiagramNode['data']['selection']
  expect(boxOfNode('flow', node('page:app/c/page.tsx', page, '/community'), [])).toMatchObject({ kind: 'page', route: '/community', planned: false })
  const model = { kind: 'model', id: 'Post' } as DiagramNode['data']['selection']
  expect(boxOfNode('flow', node('model:Post', model, 'Post'), [])).toMatchObject({ kind: 'table', name: 'Post', planned: false })
  const call = change('draft', { id: 'c2', operation: { kind: 'add_outside_call', route: '/community', service: 'stripe' } as never })
  expect(boxOfNode('flow', node('plan-call:c2', { kind: 'plan', id: 'c2' }, 'stripe'), [call])).toMatchObject({ kind: 'service', planned: true, changeId: 'c2' })
  const group = { kind: 'group', id: '/community' } as DiagramNode['data']['selection']
  expect(boxOfNode('structure', node('/community', group, 'Community'), [])).toMatchObject({ kind: 'area', planned: false })
  const file = change('draft', { id: 'c3', operation: { kind: 'add_shared_file', route: '/community', file: 'src/lib/audit.ts' } as never })
  expect(boxOfNode('structure', node('plan-file:c3', { kind: 'plan', id: 'c3' }, 'audit.ts'), [file])).toMatchObject({ kind: 'file', planned: true })
  expect(renameOperation(file.operation, 'src/lib/log.ts')).toEqual({ kind: 'add_shared_file', route: '/community', file: 'src/lib/log.ts' })
})
