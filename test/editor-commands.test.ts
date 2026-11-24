import { expect, test } from 'vitest'
import type { Change, Operation } from '../src/changes/operations.js'
import type { Position } from '../src/store/records.js'
import { createEditor, pasteOperations, steps, type EditorApi } from '../web/editor/commands.js'

/** An in-memory stand-in for the planned-change API. */
function fake() {
  let counter = 0
  const list: Change[] = []
  const saved = new Map<string, Position>()
  const api: EditorApi & { list: Change[]; saved: Map<string, Position>; author: 'human' | 'agent' } = {
    list, saved, author: 'human',
    async create(operation: Operation) {
      const change = { id: 'c' + ++counter, author: api.author, operation, state: 'draft', version: 'v' + counter } as unknown as Change
      list.push(change)
      return change
    },
    async remove(change) { list.splice(list.findIndex(item => item.id === change.id), 1) },
    async transition(change, action) { list.find(item => item.id === change.id)!.state = action === 'ready' ? 'ready' : action === 'done' ? 'done' : action === 'approve' ? 'ready' : 'draft' },
    async move(graph, moves) { for (const move of moves) saved.set(graph + ':' + move.node, move.position) },
    changes: () => list.map(item => ({ ...item })),
    positions: (graph, nodes) => Object.fromEntries(nodes.map(node => [node, saved.get(graph + ':' + node) ?? { x: 0, y: 0 }])),
  }
  return api
}
const table = (name: string): Operation => ({ kind: 'add_table', table: name })
const names = (api: ReturnType<typeof fake>) => api.list.map(item => (item.operation as { table?: string }).table)

test('creating a shape is one undo entry and redo makes it again', async () => {
  const api = fake(), editor = createEditor(api)
  expect(editor.canUndo()).toBe(false)
  await editor.run('Add table', [steps.create(table('Class'))])
  expect(names(api)).toEqual(['Class'])
  const firstId = api.list[0].id
  expect(editor.canUndo()).toBe(true)
  expect(await editor.undo()).toBeUndefined()
  expect(api.list).toHaveLength(0)
  expect(editor.canRedo()).toBe(true)
  await editor.redo()
  expect(names(api)).toEqual(['Class'])
  expect(api.list[0].id).not.toBe(firstId)
})

test('deleting several is one entry and undo restores them', async () => {
  const api = fake(), editor = createEditor(api)
  const one = await api.create(table('A')), two = await api.create(table('B'))
  await editor.run('Delete', [steps.remove([one, two])])
  expect(api.list).toHaveLength(0)
  await editor.undo()
  expect(names(api)).toEqual(['A', 'B'])
  await editor.redo()
  expect(api.list).toHaveLength(0)
})

test('renaming replaces the draft and undo brings the old one back', async () => {
  const api = fake(), editor = createEditor(api)
  const old = await api.create(table('Class'))
  await editor.run('Rename', [steps.replace(old, table('Lesson'))])
  expect(names(api)).toEqual(['Lesson'])
  await editor.undo()
  expect(names(api)).toEqual(['Class'])
})

test('a move undoes to the previous positions, and several boxes are one entry', async () => {
  const api = fake(), editor = createEditor(api)
  api.saved.set('g:a', { x: 1, y: 2 })
  await editor.run('Move', [steps.move('g', [{ node: 'a', position: { x: 40, y: 40 } }, { node: 'b', position: { x: 80, y: 60 } }])])
  expect(api.saved.get('g:a')).toEqual({ x: 40, y: 40 })
  await editor.undo()
  expect(api.saved.get('g:a')).toEqual({ x: 1, y: 2 })
  expect(api.saved.get('g:b')).toEqual({ x: 0, y: 0 })
  await editor.redo()
  expect(api.saved.get('g:b')).toEqual({ x: 80, y: 60 })
})

test('an entry whose change became ready, approved, done or agent-written is skipped and stays on the list', async () => {
  for (const state of ['ready', 'done'] as const) {
    const api = fake(), editor = createEditor(api)
    await editor.run('Add', [steps.create(table('Class'))])
    await api.transition(api.list[0], state === 'ready' ? 'ready' : 'done')
    const message = await editor.undo()
    expect(message).toContain('already ready or written by an agent')
    expect(api.list).toHaveLength(1)
    expect(editor.canUndo()).toBe(true)
  }
  const agent = fake(), editor = createEditor(agent)
  agent.author = 'agent'
  await editor.run('Add', [steps.create(table('Class'))])
  expect(await editor.undo()).toContain('written by an agent')
  expect(agent.list).toHaveLength(1)
})

test('a new action after an undo clears the redo list, and clear empties both', async () => {
  const api = fake(), editor = createEditor(api)
  await editor.run('One', [steps.create(table('A'))])
  await editor.undo()
  expect(editor.canRedo()).toBe(true)
  await editor.run('Two', [steps.create(table('B'))])
  expect(editor.canRedo()).toBe(false)
  editor.clear()
  expect(editor.canUndo()).toBe(false)
})

test('a failing step undoes the ones already applied', async () => {
  const api = fake(), editor = createEditor(api)
  const broken = { apply: async () => { throw new Error('nope') }, revert: async () => {}, canRevert: () => true }
  await expect(editor.run('Two', [steps.create(table('A')), broken])).rejects.toThrow('nope')
  expect(api.list).toHaveLength(0)
  expect(editor.canUndo()).toBe(false)
})

test('pasting gives free names, copies a connection only with both ends, and puts boxes first', () => {
  const boxes = [{ id: 'a', operation: table('Class') }, { id: 'b', operation: table('Booking') }]
  const link = { from: 'a', to: 'b', operation: { kind: 'add_relation', table: 'Class', field: 'booking', to: 'Booking' } as Operation }
  const pasted = pasteOperations(boxes, [link], new Set(['Class', 'Booking']))
  expect(pasted).toEqual([table('Class2'), table('Booking2'), { kind: 'add_relation', table: 'Class2', field: 'booking', to: 'Booking2' }])
  expect(pasteOperations([boxes[0]], [link], new Set(['Class']))).toEqual([table('Class2')])
  expect(pasteOperations(boxes, [], new Set())).toEqual([table('Class'), table('Booking')])
  const page = { id: 'p', operation: { kind: 'add_page', route: '/classes' } as Operation }
  const connect = { from: 'p', to: 'a', operation: { kind: 'connect_page', route: '/classes', table: 'Class', use: 'saves' } as Operation }
  expect(pasteOperations([page, boxes[0]], [connect], new Set(['/classes', 'Class']))).toEqual([
    { kind: 'add_page', route: '/classes2' }, table('Class2'), { kind: 'connect_page', route: '/classes2', table: 'Class2', use: 'saves' }])
})

test('a created box can be placed where it was dropped', async () => {
  const api = fake(), editor = createEditor(api)
  await editor.run('Add', [steps.create(table('Class'), { graph: 'g', node: change => 'plan:' + change.id, position: { x: 40, y: 60 } })])
  expect(api.saved.get('g:plan:' + api.list[0].id)).toEqual({ x: 40, y: 60 })
})
