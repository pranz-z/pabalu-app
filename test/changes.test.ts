import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { databaseGraph } from '../web/graphs.js'
import { withPlans } from '../web/designGraph.js'
import { scanProject } from '../src/engine/index.js'
import type { Operation } from '../src/changes/operations.js'
import { projectStore } from '../src/store/project.js'
import { fixture } from './fixture.js'

const schema = 'prisma/schema.prisma'
const book = (text = '') => 'model Book {\n id Int @id\n' + text + '\n}\n'
const shelf = 'model Shelf {\n id Int @id\n books Book[]\n}\n'
const link = ' shelfId Int\n shelf Shelf @relation(fields: [shelfId], references: [id])'
const cases: { op: Operation; before: string; after: string; conflict: string }[] = [
  { op: { kind: 'add_table', table: 'Book' }, before: shelf, after: shelf + book(), conflict: shelf + 'view Book {\n id Int @unique\n}' },
  { op: { kind: 'remove_table', table: 'Book' }, before: book(), after: '', conflict: book(' title String') },
  { op: { kind: 'rename_table', table: 'Book', to: 'Volume' }, before: book(), after: book().replace('Book', 'Volume'), conflict: book(' title String') },
  { op: { kind: 'add_field', table: 'Book', field: 'title', type: 'String', optional: true, list: false, default: '"New book"' },
    before: book(), after: book(' title String? @default("New book")'), conflict: book(' title String @default("New book")') },
  { op: { kind: 'remove_field', table: 'Book', field: 'title' }, before: book(' title String'), after: book(), conflict: book(' title String?') },
  { op: { kind: 'rename_field', table: 'Book', field: 'title', to: 'caption' }, before: book(' title String'), after: book(' caption String'), conflict: book(' title String?') },
  { op: { kind: 'add_relation', table: 'Book', field: 'shelf', to: 'Shelf' }, before: shelf + book(), after: shelf + book(link), conflict: shelf + book(' shelf String') },
  { op: { kind: 'remove_relation', table: 'Book', field: 'shelf' }, before: shelf + book(link), after: shelf + book(), conflict: shelf + book(link.replace('Shelf @', 'Shelf? @')) },
  { op: { kind: 'rename_relation', table: 'Book', field: 'shelf', to: 'container' }, before: shelf + book(link),
    after: shelf + book(link.replace(' shelf Shelf', ' container Shelf')), conflict: shelf + book(link.replace('Shelf @', 'Shelf? @')) },
]

for (const { op, before, after, conflict } of cases) {
  test(op.kind + ' stays pending, detects divergent edits, and verifies the intended result on a fresh scan', async () => {
    const root = fixture({ [schema]: before })
    const store = await projectStore(root, fixture({}))
    const initial = await scanProject(root)
    const { id } = await store.createChange(op, initial, 'human')
    await store.transition(id, 'ready', initial)
    expect((await store.changes(initial))[0].state).toBe('ready')
    expect((await store.changes(initial, true))[0].state).toBe('pending')
    await writeFile(join(root, schema), conflict)
    expect((await store.changes(await scanProject(root)))[0].state).toBe('conflict')
    await writeFile(join(root, schema), after)
    expect((await store.changes(await scanProject(root)))[0].state)
      .toBe(op.kind.startsWith('rename') ? 'needs_human_check' : 'matches_code')
  })
}

test('add-field matches all four properties including list and default', async () => {
  const root = fixture({ [schema]: book() })
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  const change = await store.createChange({ kind: 'add_field', table: 'Book', field: 'tags', type: 'String',
    optional: false, list: true, default: '["a", "b"]' }, facts, 'agent')
  await store.transition(change.id, 'ready', facts)
  for (const field of ['tags String @default("a")', 'tags String[]', 'tags String[] @default(["a","c"])', 'tags Int[] @default([1,2])']) {
    await writeFile(join(root, schema), book(field))
    expect((await store.changes(await scanProject(root)))[0].state).toBe('conflict')
  }
  await writeFile(join(root, schema), book('tags String[] @default(["a","b"])'))
  expect((await store.changes(await scanProject(root)))[0].state).toBe('matches_code')
})

test('flow operations and notes require human review while layout creates no change', async () => {
  const root = fixture({ 'app/api/books/route.ts': 'export function GET() { if (Math.random()) throw new Error("Missing"); return Response.json([]) }' })
  const user = fixture({})
  const store = await projectStore(root, user)
  const facts = await scanProject(root)
  const feature = facts.features[0]
  const from = feature.nodes.find(node => node.kind === 'entry')!.id
  const edge = feature.edges.find(edge => edge.from === from)!
  const target = feature.nodes.find(node => node.id !== from && node.id !== edge.to)!.id
  const operations: Operation[] = [
    { kind: 'add_step', feature: feature.id, after: from, text: 'Look for an available book' },
    { kind: 'remove_step', feature: feature.id, step: edge.to },
    { kind: 'reconnect_step', feature: feature.id, from, previous: edge.to, to: target },
    { kind: 'note', target: { kind: 'step', feature: feature.id, id: target }, text: 'Review boundary conditions' },
  ]
  await store.move({ graph: feature.id, node: from, position: { x: 34, y: 90 } })
  expect(await store.changes(facts)).toEqual([])
  expect((await (await projectStore(root, user)).layout())[feature.id][from]).toEqual({ x: 34, y: 90 })
  for (const op of operations) {
    const { id } = await store.createChange(op, facts, 'human')
    await store.transition(id, 'ready', facts)
    expect((await store.changes(facts, true)).find(change => change.id === id)?.state).toBe('needs_human_check')
    await store.transition(id, 'done', facts)
    expect((await store.changes(facts)).find(change => change.id === id)?.state).toBe('done')
  }
})

test('the canvas depicts planned changes and their notes with dashed lines and saved coordinates', async () => {
  const root = fixture({ [schema]: book() })
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  const field = await store.createChange({ kind: 'add_field', table: 'Book', field: 'title', type: 'String', optional: false, list: false }, facts, 'human')
  const note = await store.createChange({ kind: 'note', target: { kind: 'plan', id: field.id }, text: 'Use the public title' }, facts, 'human')
  const base = databaseGraph(facts, true)
  const moved = { x: 44, y: 90 }
  const result = withPlans(base, 'database', undefined, [note, field], { Book: moved })
  expect(result.nodes.find(node => node.id === 'Book')?.position).toEqual(moved)
  expect(result.nodes.filter(node => node.data.planned)).toHaveLength(2)
  expect(result.edges.map(edge => [edge.source, edge.target, edge.style?.strokeDasharray])).toEqual([
    ['Book', 'plan:' + field.id, '7 5'], ['plan:' + field.id, 'plan:' + note.id, '7 5'],
  ])
  expect(base.nodes).toHaveLength(1)
  expect(base.edges).toEqual([])
})
