import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import type { AiFact, AiFactState, AiFactView } from '../src/shared/ai.js'
import { projectStore, StoreError } from '../src/store/project.js'
import { fixture } from './fixture.js'

const orders: AiFact = { kind: 'model', name: 'orders', fields: [], citations: [{ file: 'main.py', line: 1, quote: 'orders = []' }],
  id: randomUUID(), client: 'test', createdAt: '2026-11-27T00:00:00.000Z', codeHash: 'b'.repeat(64) }
const view = (state: AiFactState = 'checked'): AiFactView => ({ fact: orders, state })

async function setup() {
  const root = fixture({
    'main.py': 'orders = []\n',
    'prisma/schema.prisma': 'model Book {\n id Int @id\n}',
    'lib/db.ts': "import { PrismaClient } from '@prisma/client'\nexport const db = new PrismaClient()\n",
    'app/books/page.tsx': "import { db } from '../../lib/db'\nexport default async function Page() { const books = await db.book.findMany(); return <p>{books.length}</p> }\n",
  })
  const store = await projectStore(root, fixture({}))
  return { store, facts: await scanProject(root) }
}
const note = { kind: 'note', target: { kind: 'ai_fact', id: orders.id }, text: 'Check this table with the owner' }

test('a note on an AI fact needs a human check', async () => {
  const { store, facts } = await setup()
  store.useAiFacts([view()])
  const change = await store.createChange(note, facts, 'human')
  expect(change.location).toEqual({ file: 'main.py', line: 1 })
  await store.transition(change.id, 'ready', facts, change.version)
  const [checked] = await store.changes(facts, true)
  expect(checked.state).toBe('needs_human_check')
})

test('a note on a broken AI fact becomes a conflict', async () => {
  const { store, facts } = await setup()
  store.useAiFacts([view()])
  const change = await store.createChange(note, facts, 'human')
  await store.transition(change.id, 'ready', facts, change.version)
  store.useAiFacts([view('broken')])
  const [later] = await store.changes(facts, true)
  expect(later.state).toBe('conflict')
  expect(later.detail).toContain('AI-read fact')
})

test('a note on a missing AI fact does not apply', async () => {
  const { store, facts } = await setup()
  await expect(store.createChange(note, facts, 'human')).rejects.toBeInstanceOf(StoreError)
})

test('connect_page to an AI-only table does not apply', async () => {
  const { store, facts } = await setup()
  store.useAiFacts([view()])
  const connect = { kind: 'connect_page', route: '/books', table: 'orders', use: 'shows' }
  await expect(store.createChange(connect, facts, 'human')).rejects.toMatchObject({ status: 409 })
})

test('add_table named like an AI table never reaches matches_code after rescan', async () => {
  const { store, facts } = await setup()
  store.useAiFacts([view()])
  const add = { kind: 'add_table', table: 'orders' }
  const change = await store.createChange(add, facts, 'human')
  await store.transition(change.id, 'ready', facts, change.version)
  const [checked] = await store.changes(facts, true)
  expect(checked.state).not.toBe('matches_code')
})
